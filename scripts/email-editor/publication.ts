import { isDeepStrictEqual } from 'node:util';
import {
  enqueue,
  getRequest,
  invalidateReview,
  systemContext,
  transition,
  update,
} from './core.ts';
import { outdatedReviewMessage } from './messages.ts';
import { parsePolicy } from './schema.ts';
import { authorizePublication, blockRequest, markPublished } from './workflow.ts';
import type { EditorStore } from './store.ts';
import type {
  EditorialPreparation,
  EditorialPublication,
  EditorPolicy,
  PublicationObservation,
  Review,
  WorkflowContext,
} from './types.ts';

export class PublicationRejectedError extends Error {}
export class PublicationReviewOutdatedError extends PublicationRejectedError {}
export interface PublicationTarget {
  preparation: EditorialPreparation;
  review: Review;
  treeSha: string;
}
export interface PublicationRemote {
  preflight(target: PublicationTarget): Promise<PublicationObservation | null>;
  merge(target: PublicationTarget): Promise<void>;
  reconcile(target: PublicationTarget): Promise<string | null>;
  production(
    target: PublicationTarget,
    mergeSha: string,
  ): Promise<{ url: string; deploymentId: string } | null>;
  backport(mergeSha: string): Promise<string>;
}

/** One bounded poll per call. A persisted merge intent is NEVER automatically executed again. */
export async function publishEmailRequest(
  store: EditorStore,
  id: string,
  rawPolicy: EditorPolicy,
  remote: PublicationRemote,
  drainInbox: () => Promise<void>,
  context: WorkflowContext = systemContext,
): Promise<
  | EditorialPublication['phase']
  | 'waiting_approval'
  | 'waiting_checks'
  | 'review_outdated'
  | 'deferred'
  | 'published'
> {
  const policy = parsePolicy(rawPolicy);
  return store.editingSession(async () => {
    let state = await store.read();
    const request = getRequest(state, id);
    if (request.status === 'blocked') return 'blocked';
    let attempt = state.publications.find(
      (p) => p.requestId === id && p.review.version === request.version,
    );
    if (attempt && ['complete', 'blocked'].includes(attempt.phase)) return attempt.phase;
    // Legacy supervised publications are not republished or given a new approval.
    if (!attempt && request.status === 'published') return 'published';
    if (!attempt && state.publications.some((p) => !['complete', 'blocked'].includes(p.phase)))
      return 'deferred';
    if (!policy.allowedSenders.includes(request.participant))
      throw new Error('Unauthorized participant.');
    if (
      !attempt &&
      (request.status !== 'awaiting_approval' ||
        !request.review?.approvedBy ||
        request.review.consumed)
    )
      return 'waiting_approval';
    const review = attempt?.review ?? request.review;
    const delivery = state.deliveries.find(
      (d) =>
        d.phase === 'offered' &&
        d.headSha === review?.headSha &&
        d.pullRequest?.number === review?.pullRequest,
    );
    const preparation = state.preparations.find(
      (p) => p.id === (attempt?.preparationId ?? delivery?.preparationId),
    );
    if (!review || !delivery?.treeSha || !preparation || preparation.requestId !== id)
      throw new Error('Missing validated delivery.');
    const target: PublicationTarget = { preparation, review, treeSha: delivery.treeSha };
    const checkpoint = async (change: (p: EditorialPublication) => void) => {
      state = await store.transact((current) =>
        update(current, (draft) => {
          const found = draft.publications.find(
            (p) => p.requestId === id && p.review.version === review.version,
          );
          if (!found) throw new Error('Missing publication intent.');
          change(found);
        }),
      );
      attempt = state.publications.find(
        (p) => p.requestId === id && p.review.version === review.version,
      );
    };
    try {
      if (!attempt) {
        const observation = await remote.preflight(target);
        if (!observation) return 'waiting_checks';
        // Poll authenticated inputs after the expensive checks, immediately before the short merge lease.
        await drainInbox();
        const started = await store.mailSession(async () => {
          const current = getRequest(await store.read(), id);
          if (current.status !== 'awaiting_approval' || !isDeepStrictEqual(current.review, review))
            return false;
          await store.backup();
          state = await store.transact((current) => {
            const authorized = authorizePublication(current, id, observation, policy, context);
            if (getRequest(authorized, id).status !== 'publishing') return authorized;
            return update(authorized, (draft) => {
              const consumed = getRequest(draft, id).review;
              if (!consumed) throw new Error('Missing approval.');
              draft.publications.push({
                worktreeCleanup: 'pending',
                requestId: id,
                preparationId: preparation.id,
                review: consumed,
                treeSha: target.treeSha,
                phase: 'merging',
                mergeSha: null,
                deploymentId: null,
                startedAt: context.now(),
                problemNotified: false,
                backportUrl: null,
              });
            });
          });
          if (getRequest(state, id).status !== 'publishing') return false;
          attempt = state.publications.find(
            (p) => p.requestId === id && p.review.version === review.version,
          );
          // A timeout or crash after this point only permits read-only reconciliation on the next call.
          await remote.merge(target);
          return true;
        });
        if (!started) return 'deferred';
      }
      if (!attempt) throw new Error('Missing publication intent.');
      if (attempt.phase === 'merging') {
        const mergeSha = await remote.reconcile(target);
        if (!mergeSha) throw new Error('Merge outcome remains uncertain.');
        await checkpoint((p) => {
          p.mergeSha = mergeSha;
          p.phase = 'waiting_production';
        });
      }
      if (attempt.phase === 'waiting_production') {
        if (!attempt.mergeSha) throw new Error('Missing merge.');
        const production = await remote.production(target, attempt.mergeSha);
        if (!production) {
          if (Date.parse(context.now()) - Date.parse(attempt.startedAt) > 30 * 60 * 1000)
            throw new PublicationRejectedError('Production verification timed out.');
          return 'waiting_production';
        }
        const mergeSha = attempt.mergeSha;
        state = await store.transact((current) =>
          markPublished(
            current,
            id,
            {
              headSha: review.headSha,
              mergeSha,
              productionSha: mergeSha,
              deploymentId: production.deploymentId,
              ready: true,
              url: production.url,
            },
            context,
          ),
        );
        attempt = state.publications.find(
          (p) => p.requestId === id && p.review.version === review.version,
        );
      }
      if (attempt?.phase === 'backport') {
        if (!attempt.mergeSha) throw new Error('Missing merge.');
        const url = await remote.backport(attempt.mergeSha);
        await checkpoint((p) => {
          p.backportUrl = url;
          p.phase = 'complete';
        });
      }
      return attempt?.phase ?? 'deferred';
    } catch (error) {
      state = await store.read();
      const current = getRequest(state, id);
      if (!attempt && !isDeepStrictEqual(current.review, review)) return 'deferred';
      if (!attempt && error instanceof PublicationReviewOutdatedError) {
        await store.transact((s) =>
          update(s, (draft) => {
            const request = getRequest(draft, id);
            if (!isDeepStrictEqual(request.review, review)) return;
            invalidateReview(request);
            transition(request, 'queued', 'review-outdated', context);
            enqueue(draft, request, outdatedReviewMessage, context);
          }),
        );
        return 'review_outdated';
      }
      if (error instanceof PublicationRejectedError && current.status !== 'published') {
        await store.transact((s) => {
          const blocked = blockRequest(s, id, 'editorial-publication-stopped', policy, context);
          if (!attempt?.mergeSha) return blocked;
          return update(blocked, (draft) =>
            enqueue(
              draft,
              getRequest(draft, id),
              'El cambio ya se ha fusionado, pero no he podido verificar su despliegue en producción. He avisado al responsable y conservaré el registro; no volveré a fusionarlo ni haré una reversión automática.',
              context,
            ),
          );
        });
        return 'blocked';
      }
      const notice = `Publicación ${id} v${review.version} pendiente de reconciliación. Revisa el registro privado antes de repetir cualquier operación.`;
      await store.transact((s) =>
        update(s, (draft) => {
          if (
            draft.outbox.some(
              (m) => m.requestId === id && m.audience === 'admin' && m.text === notice,
            )
          )
            return;
          const pending = draft.publications.find(
            (p) => p.requestId === id && p.review.version === review.version,
          );
          if (pending) pending.problemNotified = true;
          enqueue(draft, getRequest(draft, id), notice, context, policy.adminAddress);
          if (current.status !== 'published')
            enqueue(
              draft,
              getRequest(draft, id),
              'La publicación se ha interrumpido y estoy comprobando su estado. Te avisaré cuando pueda confirmar el resultado; no necesitas volver a aprobar.',
              context,
            );
        }),
      );
      return 'deferred';
    }
  });
}
