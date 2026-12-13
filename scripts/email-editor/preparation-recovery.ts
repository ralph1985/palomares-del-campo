import { getRequest, transition, update } from './core.ts';
import { parsePolicy } from './schema.ts';
import type { EditorPolicy, EditorState, WorkflowContext } from './types.ts';

/** Operator-only: retain a private backup and verify a scope extension before calling. */
export function reopenBlockedPreparation(
  state: EditorState,
  id: string,
  policy: EditorPolicy,
  context: WorkflowContext,
): EditorState {
  const authorized = parsePolicy(policy);
  const request = getRequest(state, id);
  const input = request.messages.at(-1);
  const preparations = state.preparations.filter(
    (p) => p.requestId === id && p.status !== 'superseded',
  );
  if (
    request.status !== 'blocked' ||
    request.review ||
    request.reviewHistory.length ||
    request.publication ||
    !authorized.allowedSenders.includes(request.participant) ||
    !input?.newText?.trim() ||
    !preparations.length ||
    preparations.some((p) => {
      const delivery = state.deliveries.find((d) => d.preparationId === p.id);
      if (p.status === 'prepared')
        return (
          !delivery ||
          delivery.phase !== 'failed' ||
          delivery.treeSha !== null ||
          delivery.headSha !== null ||
          delivery.pullRequest !== null
        );
      return !['clarified', 'blocked'].includes(p.status) || delivery !== undefined;
    }) ||
    state.outbox.some((m) => m.requestId === id && ['in_flight', 'uncertain'].includes(m.status))
  )
    throw new Error('Blocked preparation cannot be reopened safely.');
  return update(state, (draft) => {
    for (const message of draft.outbox)
      if (message.requestId === id && message.status === 'pending') message.status = 'cancelled';
    for (const p of draft.preparations)
      if (preparations.some((old) => old.id === p.id)) p.status = 'superseded';
    for (const delivery of draft.deliveries)
      if (preparations.some((p) => p.id === delivery.preparationId)) delivery.phase = 'superseded';
    transition(getRequest(draft, id), 'received', 'operator-scope-extension-authorized', context);
  });
}
