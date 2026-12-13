import { enqueue, hash, invalidateReview, transition, update } from './core.ts';
import { parseIncomingMessage, parsePolicy, parseState } from './schema.ts';
import type {
  EditRequest,
  EditorPolicy,
  EditorState,
  IncomingMessage,
  WorkflowContext,
} from './types.ts';
import {
  receivedMessage,
  unreadableReplyMessage,
  noReviewMessage,
  invalidApprovalMessage,
} from './messages.ts';

export function parseApproval(text: string | null): string | null {
  if (text === null) return null;
  return /^APROBAR ([a-f0-9]{32})$/.exec(text.trim())?.[1] ?? null;
}

const deliveryKey = (message: IncomingMessage): string =>
  JSON.stringify([message.account, message.mailbox, message.uidValidity, message.uid]);

function fingerprint(message: IncomingMessage): string {
  return hash(
    JSON.stringify([
      message.messageId,
      message.inReplyTo,
      message.references,
      message.from,
      message.subject,
      message.text,
      ...(message.sourceHash ? [message.sourceHash] : []),
    ]),
  );
}

function findThread(state: EditorState, message: IncomingMessage): EditRequest | undefined {
  if (message.threadRequestId !== undefined) {
    if (message.threadRequestId === null) return undefined;
    const request = state.requests.find((item) => item.id === message.threadRequestId);
    if (!request) throw new Error('Verified body references an unknown request.');
    return request;
  }
  const owner = (id: string): EditRequest | undefined =>
    state.requests.find(
      (request) =>
        request.messages.some((incoming) => incoming.messageId === id) ||
        state.outbox.some(
          (outgoing) => outgoing.requestId === request.id && outgoing.messageId === id,
        ),
    );
  if (message.inReplyTo !== null) {
    const direct = owner(message.inReplyTo);
    if (direct) return direct;
  }
  const owners = new Set(message.references.map(owner).filter((request) => request !== undefined));
  if (owners.size > 1) throw new Error('Ambiguous thread references.');
  return [...owners][0];
}

function appendReply(
  state: EditorState,
  request: EditRequest,
  message: IncomingMessage,
  context: WorkflowContext,
): void {
  request.messages.push(message);
  const code = parseApproval(message.newText);
  if (code !== null || message.newText === null || /^APROBAR\b/.test(message.newText.trim())) {
    if (
      code !== null &&
      request.status === 'awaiting_approval' &&
      request.review &&
      !request.review.consumed &&
      hash(code) === request.review.codeHash
    ) {
      request.review.approvedBy = message.messageId;
      transition(request, 'awaiting_approval', 'approval-recorded', context);
    } else {
      enqueue(
        state,
        request,
        message.newText === null
          ? unreadableReplyMessage
          : request.review
            ? invalidApprovalMessage
            : noReviewMessage,
        context,
      );
    }
    return;
  }
  if (!message.newText.trim()) return;
  invalidateReview(request);
  transition(request, 'received', 'new-instructions', context);
}

/** No provider calls. authenticated/newText must come from a trusted transport adapter. */
export function receiveMessage(
  current: EditorState,
  raw: unknown,
  rawPolicy: EditorPolicy,
  context: WorkflowContext,
): EditorState {
  const state = parseState(current);
  const message = parseIncomingMessage(raw);
  const policy = parsePolicy(rawPolicy);
  const key = deliveryKey(message);
  const contentHash = fingerprint(message);
  const previous = state.receipts.find((receipt) => receipt.deliveryKey === key);
  if (previous) {
    if (previous.fingerprint !== contentHash)
      throw new Error('Delivery identity has conflicting content.');
    return state;
  }
  const sender = message.from[0];
  const admitted =
    sender !== undefined &&
    message.from.length === 1 &&
    policy.allowedSenders.includes(sender) &&
    message.authenticated &&
    !message.automatic;
  const repeated = admitted
    ? state.receipts.find(
        (receipt) => receipt.requestId !== null && receipt.messageId === message.messageId,
      )
    : undefined;
  if (repeated && repeated.fingerprint !== contentHash)
    throw new Error('Message-ID has conflicting content.');

  return update(state, (draft) => {
    let requestId: string | null = repeated?.requestId ?? null;
    if (admitted && !repeated) {
      let request = findThread(draft, message);
      if (request && request.participant !== sender) {
        // A known thread belonging to someone else must not become a new request.
      } else if (
        (request &&
          ['publishing', 'published'].includes(request.status) &&
          message.newText?.trim() &&
          !/^APROBAR\b/.test(message.newText.trim())) ||
        (!request &&
          (message.subject.startsWith('[WEB PALOMARES]') ||
            (message.threadRequestId === null &&
              message.subject.replace(/^(?:re:\s*)+/i, '').startsWith('[WEB PALOMARES]'))))
      ) {
        request = {
          id: context.id(),
          participant: sender,
          subject: message.subject,
          status: 'received',
          version: 0,
          messages: [message],
          history: [],
          review: null,
          reviewHistory: [],
          publication: null,
        };
        draft.requests.push(request);
        transition(request, 'received', 'request-received', context);
        enqueue(draft, request, receivedMessage, context);
        requestId = request.id;
      } else if (request) {
        appendReply(draft, request, message, context);
        requestId = request.id;
      }
    }
    draft.receipts.push({
      deliveryKey: key,
      messageId: message.messageId,
      fingerprint: contentHash,
      requestId,
    });
  });
}
