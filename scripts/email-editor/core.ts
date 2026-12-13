import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { parseState } from './schema.ts';
import type { EditRequest, EditorState, RequestStatus, WorkflowContext } from './types.ts';

export const systemContext: WorkflowContext = {
  now: () => new Date().toISOString(),
  id: () => randomUUID(),
  code: () => randomBytes(16).toString('hex'),
};
export const hash = (value: string): string => createHash('sha256').update(value).digest('hex');

export function update(state: EditorState, change: (draft: EditorState) => void): EditorState {
  const draft = parseState(state);
  change(draft);
  draft.revision += 1;
  return parseState(draft);
}

export function getRequest(state: EditorState, id: string): EditRequest {
  const request = state.requests.find((item) => item.id === id);
  if (!request) throw new Error('Unknown edit request.');
  return request;
}

export function requireStatus(request: EditRequest, allowed: readonly RequestStatus[]): void {
  if (!allowed.includes(request.status))
    throw new Error('Action is not valid in this request state.');
}

export function requireInput(request: EditRequest, messageId: string): void {
  if (request.messages.at(-1)?.messageId !== messageId) {
    throw new Error('Editing result is based on outdated instructions.');
  }
}

export function invalidateReview(request: EditRequest): void {
  if (request.review) request.reviewHistory.push(request.review);
  request.review = null;
}

export function transition(
  request: EditRequest,
  to: RequestStatus,
  reason: string,
  context: WorkflowContext,
): void {
  request.history.push({ at: context.now(), from: request.status, to, reason });
  request.status = to;
}

export function enqueue(
  state: EditorState,
  request: EditRequest,
  text: string,
  context: WorkflowContext,
  adminAddress?: string,
): void {
  const last = request.messages.at(-1);
  if (!last) throw new Error('Cannot reply without an incoming message.');
  const id = context.id();
  state.outbox.push({
    id,
    requestId: request.id,
    messageId: `<${id}@${context.messageIdDomain ?? 'email-editor.invalid'}>`,
    to: adminAddress ?? request.participant,
    audience: adminAddress ? 'admin' : 'participant',
    subject: request.subject,
    inReplyTo: last.messageId,
    references: [...new Set([...last.references, last.messageId])].slice(-50),
    text,
    status: 'pending',
  });
}

export function requireIdleWorker(state: EditorState, requestId: string): void {
  if (
    state.requests.some(
      (request) =>
        request.id !== requestId && ['editing', 'checking', 'publishing'].includes(request.status),
    )
  ) {
    throw new Error('Another request owns the editing/publication slot.');
  }
}
