import { enqueue, getRequest, systemContext, update } from './core.ts';
import { parsePolicy } from './schema.ts';
import { blockRequest, offerPreview } from './workflow.ts';
import { SharedWorktreeBusyError } from './worktree.ts';
import type { EditorStore } from './store.ts';
import type {
  EditorialDelivery,
  EditorialPreparation,
  EditorPolicy,
  EditorState,
  PublicationObservation,
  WorkflowContext,
} from './types.ts';

export class DeliveryRejectedError extends Error {}
export interface DeliveryWorkspace {
  validate(preparation: EditorialPreparation): Promise<string>;
  commit(preparation: EditorialPreparation, treeSha: string): Promise<string>;
  push(preparation: EditorialPreparation, headSha: string): Promise<void>;
}
export interface DeliveryRemote {
  pullRequest(
    preparation: EditorialPreparation,
    headSha: string,
  ): Promise<{ number: number; url: string }>;
  observe(
    preparation: EditorialPreparation,
    headSha: string,
    pullRequest: number,
  ): Promise<PublicationObservation | null>;
}

function deliveryFor(state: EditorState, id: string): EditorialDelivery {
  const found = state.deliveries.find((delivery) => delivery.preparationId === id);
  if (!found) throw new Error('Missing delivery.');
  return found;
}

/** Durable checkpoints surround every external mutation. Each call polls CI/Preview at most once. */
export async function deliverEmailRequest(
  store: EditorStore,
  preparationId: string,
  rawPolicy: EditorPolicy,
  workspace: DeliveryWorkspace,
  remote: DeliveryRemote,
  context: WorkflowContext = systemContext,
): Promise<EditorialDelivery['phase'] | 'deferred'> {
  const policy = parsePolicy(rawPolicy);
  return store.editingSession(async () => {
    let state = await store.read();
    const preparation = state.preparations.find((item) => item.id === preparationId);
    if (!preparation || preparation.status !== 'prepared')
      throw new Error('Preparation is not ready for delivery.');
    const request = getRequest(state, preparation.requestId);
    if (!policy.allowedSenders.includes(request.participant))
      throw new Error('Participant is no longer authorized.');
    const existing = state.deliveries.find((delivery) => delivery.preparationId === preparationId);
    if (existing && ['offered', 'failed', 'superseded'].includes(existing.phase))
      return existing.phase;
    if (!existing)
      state = await store.transact((current) =>
        update(current, (draft) => {
          draft.deliveries.push({
            preparationId,
            phase: 'validating',
            treeSha: null,
            headSha: null,
            pullRequest: null,
            problemNotified: false,
          });
        }),
      );
    const checkpoint = async (
      change?: (delivery: EditorialDelivery) => void,
    ): Promise<EditorialDelivery> => {
      state = await store.transact((current) => {
        const target = getRequest(current, preparation.requestId);
        if (
          target.status !== 'checking' ||
          target.messages.at(-1)?.messageId !== preparation.sourceMessageId
        ) {
          return update(current, (draft) => {
            deliveryFor(draft, preparationId).phase = 'superseded';
          });
        }
        return change
          ? update(current, (draft) => change(deliveryFor(draft, preparationId)))
          : current;
      });
      return deliveryFor(state, preparationId);
    };
    try {
      let delivery = await checkpoint();
      if (delivery.phase === 'superseded') return delivery.phase;
      if (delivery.phase === 'validating') {
        const treeSha = await workspace.validate(preparation);
        delivery = await checkpoint((target) => {
          target.treeSha = treeSha;
          target.phase = 'committing';
        });
      }
      if (delivery.phase === 'committing') {
        if (!delivery.treeSha) throw new DeliveryRejectedError('Missing tree.');
        const headSha = await workspace.commit(preparation, delivery.treeSha);
        delivery = await checkpoint((target) => {
          target.headSha = headSha;
          target.phase = 'pushing';
        });
      }
      if (delivery.phase === 'pushing') {
        if (!delivery.headSha) throw new DeliveryRejectedError('Missing commit.');
        await workspace.push(preparation, delivery.headSha);
        delivery = await checkpoint((target) => {
          target.phase = 'opening_pr';
        });
      }
      if (delivery.phase === 'opening_pr') {
        if (!delivery.headSha) throw new DeliveryRejectedError('Missing commit.');
        const pr = await remote.pullRequest(preparation, delivery.headSha);
        delivery = await checkpoint((target) => {
          target.pullRequest = pr;
          target.phase = 'waiting_preview';
        });
      }
      if (delivery.phase === 'waiting_preview') {
        if (!delivery.headSha || !delivery.pullRequest)
          throw new DeliveryRejectedError('Missing remote evidence.');
        const observation = await remote.observe(
          preparation,
          delivery.headSha,
          delivery.pullRequest.number,
        );
        if (!observation) return 'waiting_preview';
        if (
          observation.baseSha !== preparation.baseSha ||
          observation.headSha !== delivery.headSha ||
          observation.pullRequest !== delivery.pullRequest.number
        )
          throw new DeliveryRejectedError('Preview evidence differs from the delivery.');
        state = await store.transact((current) => {
          const target = getRequest(current, preparation.requestId);
          if (
            target.status !== 'checking' ||
            target.messages.at(-1)?.messageId !== preparation.sourceMessageId
          ) {
            return update(current, (draft) => {
              deliveryFor(draft, preparationId).phase = 'superseded';
            });
          }
          const next = offerPreview(
            current,
            preparation.requestId,
            preparation.sourceMessageId,
            observation,
            `${preparation.codePlan?.message ?? 'He preparado una versión de prueba de tu cambio.'} Rama: ${preparation.branch}.`,
            context,
          );
          return update(next, (draft) => {
            deliveryFor(draft, preparationId).phase = 'offered';
          });
        });
        return deliveryFor(state, preparationId).phase;
      }
      return delivery.phase;
    } catch (error) {
      if (error instanceof SharedWorktreeBusyError) return 'deferred';
      const current = await checkpoint();
      if (current.phase === 'superseded') return current.phase;
      if (error instanceof DeliveryRejectedError) {
        await store.transact((state) => {
          const failed = update(state, (draft) => {
            deliveryFor(draft, preparationId).phase = 'failed';
          });
          return blockRequest(
            failed,
            preparation.requestId,
            'editorial-delivery-failed',
            policy,
            context,
          );
        });
        return 'failed';
      }
      await store.transact((state) => {
        if (deliveryFor(state, preparationId).problemNotified) return state;
        return update(state, (draft) => {
          deliveryFor(draft, preparationId).problemNotified = true;
          const target = getRequest(draft, preparation.requestId);
          enqueue(
            draft,
            target,
            'La preparación del enlace de prueba se ha interrumpido temporalmente. Conservaré el avance para reintentarlo.',
            context,
          );
          enqueue(
            draft,
            target,
            `Entrega ${preparation.id} pendiente de reintento. Revisa el registro privado.`,
            context,
            policy.adminAddress,
          );
        });
      });
      return 'deferred';
    }
  });
}
