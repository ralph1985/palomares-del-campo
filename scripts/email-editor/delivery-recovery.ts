import { getRequest, requireIdleWorker, requireInput, transition, update } from './core.ts';
import { parsePolicy } from './schema.ts';
import { offerPreview } from './workflow.ts';
import { blockedMessage, administratorMessage } from './messages.ts';
import type {
  EditorState,
  EditorPolicy,
  PublicationObservation,
  WorkflowContext,
} from './types.ts';

/** Operator reconciliation only, after independently verifying fresh remote evidence. */
export function reconcileFailedPreview(
  state: EditorState,
  id: string,
  observation: PublicationObservation,
  policy: EditorPolicy,
  context: WorkflowContext,
): EditorState {
  const authorized = parsePolicy(policy);
  const preparation = state.preparations.find((item) => item.id === id);
  const delivery = state.deliveries.find((item) => item.preparationId === id);
  if (
    !preparation ||
    !delivery ||
    delivery.phase !== 'failed' ||
    !delivery.pullRequest ||
    delivery.headSha !== observation.headSha ||
    preparation.baseSha !== observation.baseSha ||
    delivery.pullRequest.number !== observation.pullRequest
  )
    throw new Error('Recovery evidence does not match failed delivery.');
  const request = getRequest(state, preparation.requestId);
  requireIdleWorker(state, request.id);
  requireInput(request, preparation.sourceMessageId);
  if (
    request.status !== 'blocked' ||
    request.history.at(-1)?.reason !== 'editorial-delivery-failed' ||
    !authorized.allowedSenders.includes(request.participant)
  )
    throw new Error('Request cannot resume.');
  const restored = update(state, (draft) => {
    const target = getRequest(draft, request.id);
    transition(target, 'checking', 'preview-access-reconciled', context);
    for (const message of draft.outbox)
      if (
        message.requestId === request.id &&
        message.inReplyTo === preparation.sourceMessageId &&
        message.status === 'pending' &&
        (message.text === blockedMessage ||
          message.text === administratorMessage(request.id, 'editorial-delivery-failed'))
      )
        message.status = 'cancelled';
  });
  const reviewed = offerPreview(
    restored,
    request.id,
    preparation.sourceMessageId,
    observation,
    `He preparado una versión de prueba de tu cambio. Rama: ${preparation.branch}.`,
    context,
  );
  return update(reviewed, (draft) => {
    const target = draft.deliveries.find((item) => item.preparationId === id);
    if (!target) throw new Error('Missing delivery.');
    target.phase = 'offered';
  });
}
