import type { EditorPolicy, EditorState, EditRequest, IncomingMessage, Review } from './types.ts';
import { deliveryStatuses, requestStatuses } from './types.ts';
import * as v from './validation.ts';
import { assertPreparationRelationships, parsePreparation } from './preparation-schema.ts';
import { assertDeliveryRelationships, parseDelivery } from './delivery-schema.ts';
import { assertPublicationRelationships, parsePublication } from './publication-schema.ts';
import { assertWorkerJobs, parseWorkerJob } from './worker-schema.ts';

export function parsePolicy(value: unknown): EditorPolicy {
  const item = v.record(value);
  const policy = {
    allowedSenders: v.list(item.allowedSenders, v.address),
    ownAddress: v.address(item.ownAddress),
    adminAddress: v.address(item.adminAddress),
  };
  v.unique(policy.allowedSenders);
  if (!policy.allowedSenders.length || policy.allowedSenders.includes(policy.ownAddress)) {
    throw new Error('Sender policy must exclude the worker and include an authorized sender.');
  }
  return policy;
}

export function parseIncomingMessage(value: unknown): IncomingMessage {
  const item = v.record(value);
  const message: IncomingMessage = {
    account: v.nonempty(item.account),
    mailbox: v.nonempty(item.mailbox),
    uidValidity: v.integer(item.uidValidity, 1),
    uid: v.integer(item.uid, 1),
    messageId: v.messageId(item.messageId),
    inReplyTo: v.nullable(item.inReplyTo, v.messageId),
    references: v.list(item.references, v.messageId),
    from: v.list(item.from, v.address),
    subject: v.string(item.subject),
    text: v.string(item.text),
    newText: v.nullable(item.newText, v.string),
    authenticated: v.boolean(item.authenticated),
    automatic: v.boolean(item.automatic),
    ...(item.sourceHash === undefined ? {} : { sourceHash: v.digest(item.sourceHash) }),
    ...(item.threadRequestId === undefined
      ? {}
      : { threadRequestId: v.nullable(item.threadRequestId, v.identifier) }),
  };
  if (
    /[\r\n]/.test(message.subject) ||
    message.text.length > 100_000 ||
    (message.newText !== null && !message.text.includes(message.newText)) ||
    (message.threadRequestId !== undefined &&
      (message.inReplyTo !== null || message.references.length > 0))
  ) {
    throw new Error('Invalid normalized message content.');
  }
  return message;
}

export function parseReview(value: unknown): Review {
  const item = v.record(value);
  return {
    version: v.integer(item.version, 1),
    baseSha: v.sha(item.baseSha),
    headSha: v.sha(item.headSha),
    pullRequest: v.integer(item.pullRequest, 1),
    deploymentId: v.nonempty(item.deploymentId),
    previewUrl: v.httpsUrl(item.previewUrl),
    codeHash: v.digest(item.codeHash),
    approvedBy: v.nullable(item.approvedBy, v.messageId),
    consumed: v.boolean(item.consumed),
  };
}

function parseRequest(value: unknown): EditRequest {
  const item = v.record(value);
  return {
    id: v.identifier(item.id),
    participant: v.address(item.participant),
    subject: v.string(item.subject),
    status: v.choice(item.status, requestStatuses),
    version: v.integer(item.version),
    messages: v.list(item.messages, parseIncomingMessage),
    history: v.list(item.history, (raw) => {
      const event = v.record(raw);
      const at = v.nonempty(event.at);
      if (!Number.isFinite(Date.parse(at))) throw new Error('Invalid transition date.');
      return {
        at,
        from: v.choice(event.from, requestStatuses),
        to: v.choice(event.to, requestStatuses),
        reason: v.nonempty(event.reason),
      };
    }),
    review: v.nullable(item.review, parseReview),
    reviewHistory: v.list(item.reviewHistory, parseReview),
    publication: v.nullable(item.publication, (raw) => {
      const publication = v.record(raw);
      return {
        mergeSha: v.sha(publication.mergeSha),
        productionSha: v.sha(publication.productionSha),
        url: v.httpsUrl(publication.url),
      };
    }),
  };
}

export function parseState(value: unknown): EditorState {
  const item = v.record(value);
  if (item.schemaVersion !== 1) throw new Error('Unsupported editor state schema.');
  const state: EditorState = {
    schemaVersion: 1,
    revision: v.integer(item.revision),
    workerJobs: item.workerJobs === undefined ? [] : v.list(item.workerJobs, parseWorkerJob),
    publications:
      item.publications === undefined ? [] : v.list(item.publications, parsePublication),
    deliveries: item.deliveries === undefined ? [] : v.list(item.deliveries, parseDelivery),
    preparations:
      item.preparations === undefined ? [] : v.list(item.preparations, parsePreparation),
    mailbox:
      item.mailbox === undefined
        ? null
        : v.nullable(item.mailbox, (raw) => {
            const cursor = v.record(raw);
            return {
              account: v.nonempty(cursor.account),
              mailbox: v.nonempty(cursor.mailbox),
              uidValidity: v.integer(cursor.uidValidity, 1),
              lastUid: v.integer(cursor.lastUid),
            };
          }),
    requests: v.list(item.requests, parseRequest),
    receipts: v.list(item.receipts, (raw) => {
      const receipt = v.record(raw);
      return {
        deliveryKey: v.nonempty(receipt.deliveryKey),
        messageId: v.messageId(receipt.messageId),
        fingerprint: v.digest(receipt.fingerprint),
        requestId: v.nullable(receipt.requestId, v.identifier),
      };
    }),
    outbox: v.list(item.outbox, (raw) => {
      const message = v.record(raw);
      return {
        id: v.identifier(message.id),
        requestId: v.identifier(message.requestId),
        messageId: v.messageId(message.messageId),
        to: v.address(message.to),
        audience: v.choice(message.audience, ['participant', 'admin']),
        subject: v.string(message.subject),
        inReplyTo: v.messageId(message.inReplyTo),
        references: v.list(message.references, v.messageId),
        text: v.nonempty(message.text),
        status: v.choice(message.status, deliveryStatuses),
      };
    }),
  };
  assertRelationships(state);
  assertPreparationRelationships(state);
  assertDeliveryRelationships(state);
  assertPublicationRelationships(state);
  assertWorkerJobs(state);
  return state;
}

function assertRelationships(state: EditorState): void {
  v.unique(state.requests.map((request) => request.id));
  v.unique(state.receipts.map((receipt) => receipt.deliveryKey));
  v.unique(state.outbox.map((message) => message.id));
  v.unique([
    ...state.requests.flatMap((request) => request.messages.map((message) => message.messageId)),
    ...state.outbox.map((message) => message.messageId),
  ]);
  if (
    state.requests.filter((request) =>
      ['editing', 'checking', 'publishing'].includes(request.status),
    ).length > 1
  ) {
    throw new Error('Multiple requests own the editing/publication slot.');
  }
  for (const request of state.requests) {
    if (
      !request.messages.length ||
      request.messages.some(
        (message) =>
          message.from.length !== 1 ||
          message.from[0] !== request.participant ||
          !message.authenticated ||
          message.automatic,
      )
    ) {
      throw new Error('Invalid request participant or messages.');
    }
    if (
      !request.history.length ||
      request.history.at(-1)?.to !== request.status ||
      request.history.some(
        (event, index) => index > 0 && request.history[index - 1]?.to !== event.from,
      )
    ) {
      throw new Error('Invalid request transition history.');
    }
    if (
      request.messages.some(
        (message) =>
          !state.receipts.some(
            (receipt) =>
              receipt.requestId === request.id && receipt.messageId === message.messageId,
          ),
      )
    ) {
      throw new Error('Incoming message has no durable receipt.');
    }
    if (
      (request.review && request.review.version !== request.version) ||
      [...request.reviewHistory, ...(request.review ? [request.review] : [])].some(
        (review) =>
          review.version > request.version ||
          (review.approvedBy !== null &&
            !request.messages.some((message) => message.messageId === review.approvedBy)),
      )
    ) {
      throw new Error('Review is not bound to this request version.');
    }
    if (
      ['awaiting_approval', 'publishing', 'published'].includes(request.status) &&
      !request.review
    ) {
      throw new Error('Missing review for request state.');
    }
    if (
      ['publishing', 'published'].includes(request.status) &&
      (!request.review?.approvedBy || !request.review.consumed)
    ) {
      throw new Error('Publication lacks consumed approval.');
    }
    if (
      (request.status === 'published') !== (request.publication !== null) ||
      (request.publication && request.publication.mergeSha !== request.publication.productionSha)
    ) {
      throw new Error('Invalid production evidence.');
    }
  }
  for (const receipt of state.receipts) {
    if (
      receipt.requestId !== null &&
      !state.requests.some((request) => request.id === receipt.requestId)
    ) {
      throw new Error('Receipt references an unknown request.');
    }
  }
  for (const message of state.outbox) {
    const request = state.requests.find((candidate) => candidate.id === message.requestId);
    if (
      !request ||
      (message.audience === 'participant' && message.to !== request.participant) ||
      /[\r\n]/.test(message.subject) ||
      !request.messages.some((incoming) => incoming.messageId === message.inReplyTo)
    ) {
      throw new Error('Outgoing message is not bound to its request.');
    }
  }
}
