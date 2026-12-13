import {
  enqueue,
  getRequest,
  hash,
  invalidateReview,
  requireIdleWorker,
  requireInput,
  requireStatus,
  transition,
  update,
} from './core.ts';
import { parsePolicy } from './schema.ts';
import type {
  EditorPolicy,
  EditorState,
  PublicationObservation,
  WorkflowContext,
} from './types.ts';
import * as v from './validation.ts';
import {
  previewMessage,
  publishedMessage,
  outdatedReviewMessage,
  blockedMessage,
  administratorMessage,
} from './messages.ts';

export function askQuestion(
  state: EditorState,
  id: string,
  question: string,
  context: WorkflowContext,
): EditorState {
  return update(state, (draft) => {
    const request = getRequest(draft, id);
    requireStatus(request, ['received', 'queued']);
    transition(request, 'clarifying', 'clarification-needed', context);
    enqueue(draft, request, v.nonempty(question), context);
  });
}

export function queueRequest(
  state: EditorState,
  id: string,
  context: WorkflowContext,
): EditorState {
  return update(state, (draft) => {
    const request = getRequest(draft, id);
    requireStatus(request, ['received']);
    transition(request, 'queued', 'scope-confirmed', context);
  });
}

export function startEditing(
  state: EditorState,
  id: string,
  context: WorkflowContext,
): EditorState {
  return update(state, (draft) => {
    requireIdleWorker(draft, id);
    const request = getRequest(draft, id);
    requireStatus(request, ['queued']);
    transition(request, 'editing', 'editing-started', context);
  });
}

export function markChecking(
  state: EditorState,
  id: string,
  sourceMessageId: string,
  context: WorkflowContext,
): EditorState {
  return update(state, (draft) => {
    const request = getRequest(draft, id);
    requireStatus(request, ['editing']);
    requireInput(request, sourceMessageId);
    transition(request, 'checking', 'changes-prepared', context);
  });
}

function validateObservation(observation: PublicationObservation): void {
  v.sha(observation.baseSha);
  v.sha(observation.headSha);
  v.integer(observation.pullRequest, 1);
  v.nonempty(observation.deploymentId);
  v.httpsUrl(observation.previewUrl);
  if (
    observation.checksPassed !== true ||
    observation.previewAccessible !== true ||
    observation.pullRequestOpen !== true
  ) {
    throw new Error('Checks, open PR and accessible Preview are required.');
  }
}

export function offerPreview(
  state: EditorState,
  id: string,
  sourceMessageId: string,
  observation: PublicationObservation,
  summary: string,
  context: WorkflowContext,
): EditorState {
  validateObservation(observation);
  const code = v.matching(context.code(), /^[a-f0-9]{32}$/);
  return update(state, (draft) => {
    const request = getRequest(draft, id);
    requireStatus(request, ['checking']);
    requireInput(request, sourceMessageId);
    request.version += 1;
    request.review = {
      version: request.version,
      baseSha: observation.baseSha,
      headSha: observation.headSha,
      pullRequest: observation.pullRequest,
      deploymentId: observation.deploymentId,
      previewUrl: observation.previewUrl,
      codeHash: hash(code),
      approvedBy: null,
      consumed: false,
    };
    transition(request, 'awaiting_approval', 'preview-ready', context);
    enqueue(
      draft,
      request,
      previewMessage(v.nonempty(summary), observation.previewUrl, code),
      context,
    );
  });
}

/** Consumes approval locally; the publisher must also enforce remote merge guards. */
export function authorizePublication(
  state: EditorState,
  id: string,
  observation: PublicationObservation,
  rawPolicy: EditorPolicy,
  context: WorkflowContext,
): EditorState {
  const policy = parsePolicy(rawPolicy);
  validateObservation(observation);
  return update(state, (draft) => {
    requireIdleWorker(draft, id);
    const request = getRequest(draft, id);
    requireStatus(request, ['awaiting_approval']);
    const review = request.review;
    if (
      !policy.allowedSenders.includes(request.participant) ||
      !review?.approvedBy ||
      review.consumed
    ) {
      throw new Error('No current authorization to publish.');
    }
    if (
      review.baseSha !== observation.baseSha ||
      review.headSha !== observation.headSha ||
      review.pullRequest !== observation.pullRequest ||
      review.deploymentId !== observation.deploymentId ||
      review.previewUrl !== observation.previewUrl
    ) {
      invalidateReview(request);
      transition(request, 'queued', 'review-outdated', context);
      enqueue(draft, request, outdatedReviewMessage, context);
      return;
    }
    review.consumed = true;
    transition(request, 'publishing', 'approval-consumed', context);
  });
}

export function markPublished(
  state: EditorState,
  id: string,
  evidence: {
    headSha: string;
    mergeSha: string;
    productionSha: string;
    deploymentId?: string;
    ready: boolean;
    url: string;
  },
  context: WorkflowContext,
): EditorState {
  v.sha(evidence.mergeSha);
  v.sha(evidence.productionSha);
  v.httpsUrl(evidence.url);
  return update(state, (draft) => {
    const request = getRequest(draft, id);
    requireStatus(request, ['publishing']);
    if (
      evidence.ready !== true ||
      evidence.headSha !== request.review?.headSha ||
      evidence.mergeSha !== evidence.productionSha
    ) {
      throw new Error('Production deployment does not match the approved merge.');
    }
    request.publication = {
      mergeSha: evidence.mergeSha,
      productionSha: evidence.productionSha,
      url: evidence.url,
    };
    for (const attempt of draft.publications)
      if (attempt.requestId === id && attempt.phase === 'waiting_production') {
        if (attempt.mergeSha !== evidence.mergeSha) throw new Error('Publication merge differs.');
        attempt.deploymentId = v.matching(evidence.deploymentId, /^dpl_[a-zA-Z0-9]+$/);
        attempt.phase = 'backport';
      }
    transition(request, 'published', 'production-verified', context);
    enqueue(draft, request, publishedMessage(evidence.url), context);
  });
}

export function blockRequest(
  state: EditorState,
  id: string,
  reason: string,
  rawPolicy: EditorPolicy,
  context: WorkflowContext,
): EditorState {
  const policy = parsePolicy(rawPolicy);
  const safeReason = v.matching(reason, /^[a-z][a-z0-9-]{0,79}$/);
  return update(state, (draft) => {
    const request = getRequest(draft, id);
    requireStatus(request, [
      'received',
      'clarifying',
      'queued',
      'editing',
      'checking',
      'awaiting_approval',
      'publishing',
    ]);
    for (const attempt of draft.publications)
      if (attempt.requestId === id && !['complete', 'blocked'].includes(attempt.phase))
        attempt.phase = 'blocked';
    invalidateReview(request);
    transition(request, 'blocked', safeReason, context);
    enqueue(draft, request, blockedMessage, context);
    enqueue(
      draft,
      request,
      administratorMessage(request.id, safeReason),
      context,
      policy.adminAddress,
    );
  });
}
