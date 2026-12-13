import { getRequest, hash, transition, update } from './core.ts';
import { parseApproval } from './inbox.ts';
import { parseIncomingMessage, parsePolicy } from './schema.ts';
import type { EditorPolicy, EditorState, IncomingMessage, WorkflowContext } from './types.ts';

/** Operator-only repair of a rejected approval. Caller must retain an immutable state backup. */
export function reconcileMisroutedApproval(
  state: EditorState,
  sourceRequestId: string,
  targetRequestId: string,
  raw: IncomingMessage,
  policy: EditorPolicy,
  context: WorkflowContext,
): EditorState {
  const authorized = parsePolicy(policy);
  const input = parseIncomingMessage(raw);
  const source = getRequest(state, sourceRequestId);
  const target = getRequest(state, targetRequestId);
  const original = source.messages[0];
  const code = parseApproval(input.newText);
  const receipt = state.receipts.find(
    (item) => item.requestId === source.id && item.messageId === input.messageId,
  );
  if (
    source.id === target.id ||
    source.status !== 'received' ||
    source.messages.length !== 1 ||
    source.history.length !== 1 ||
    source.version !== 0 ||
    source.review ||
    source.reviewHistory.length ||
    source.publication ||
    !original ||
    !receipt ||
    input.threadRequestId !== target.id ||
    !input.authenticated ||
    input.automatic ||
    input.from.length !== 1 ||
    input.from[0] !== target.participant ||
    source.participant !== target.participant ||
    !authorized.allowedSenders.includes(target.participant) ||
    input.sourceHash !== original.sourceHash ||
    !input.sourceHash ||
    input.messageId !== original.messageId ||
    input.uid !== original.uid ||
    input.uidValidity !== original.uidValidity ||
    input.account !== original.account ||
    input.text !== original.text ||
    input.subject !== original.subject ||
    target.status !== 'awaiting_approval' ||
    target.messages.some(
      (message) =>
        message.account === input.account &&
        message.uidValidity === input.uidValidity &&
        message.uid >= input.uid,
    ) ||
    !target.review ||
    target.review.consumed ||
    !code ||
    hash(code) !== target.review.codeHash ||
    state.outbox.some((item) => item.requestId === source.id && item.status !== 'pending')
  ) {
    throw new Error('Approval cannot be reconciled safely.');
  }
  return update(state, (draft) => {
    const request = getRequest(draft, target.id);
    const review = request.review;
    if (!review) throw new Error('Missing reviewed version.');
    draft.requests = draft.requests.filter((item) => item.id !== source.id);
    for (const item of draft.receipts) if (item.requestId === source.id) item.requestId = target.id;
    for (const message of draft.outbox)
      if (message.requestId === source.id) {
        message.requestId = target.id;
        message.status = 'cancelled';
      }
    request.messages.push(input);
    review.approvedBy = input.messageId;
    transition(request, 'awaiting_approval', 'approval-routing-reconciled', context);
  });
}
