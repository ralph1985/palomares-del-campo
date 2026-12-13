import { isDeepStrictEqual } from 'node:util';
import { parseReview } from './schema.ts';
import type { EditorialPublication, EditorState } from './types.ts';
import * as v from './validation.ts';

export function parsePublication(input: unknown): EditorialPublication {
  const item = v.record(input);
  const result: EditorialPublication = {
    ...(item.worktreeCleanup === undefined
      ? {}
      : {
          worktreeCleanup: v.choice(item.worktreeCleanup, [
            'pending',
            'removing',
            'removed',
            'retained',
          ]),
        }),
    requestId: v.identifier(item.requestId),
    preparationId: v.identifier(item.preparationId),
    review: parseReview(item.review),
    treeSha: v.sha(item.treeSha),
    phase: v.choice(item.phase, [
      'merging',
      'waiting_production',
      'backport',
      'complete',
      'blocked',
    ]),
    mergeSha: v.nullable(item.mergeSha, v.sha),
    deploymentId: v.nullable(item.deploymentId, (value) => v.matching(value, /^dpl_[a-zA-Z0-9]+$/)),
    startedAt: v.nonempty(item.startedAt),
    problemNotified: v.boolean(item.problemNotified),
    backportUrl: v.nullable(item.backportUrl, (url) =>
      v.matching(url, /^https:\/\/github\.com\/ralph1985\/palomares-del-campo\/pull\/[1-9][0-9]*$/),
    ),
  };
  if (
    (result.worktreeCleanup !== undefined &&
      result.worktreeCleanup !== 'pending' &&
      result.phase !== 'complete') ||
    !Number.isFinite(Date.parse(result.startedAt)) ||
    !result.review.approvedBy ||
    !result.review.consumed ||
    (['waiting_production', 'backport', 'complete'].includes(result.phase) && !result.mergeSha) ||
    (['backport', 'complete'].includes(result.phase) && !result.deploymentId) ||
    (result.phase === 'complete' && !result.backportUrl)
  )
    throw new Error('Invalid publication checkpoint.');
  return result;
}

export function assertPublicationRelationships(state: EditorState): void {
  v.unique(state.publications.map((item) => `${item.requestId}:${item.review.version}`));
  if (state.publications.filter((item) => !['complete', 'blocked'].includes(item.phase)).length > 1)
    throw new Error('Multiple active publications.');
  for (const item of state.publications) {
    const request = state.requests.find((r) => r.id === item.requestId);
    const preparation = state.preparations.find((p) => p.id === item.preparationId);
    const delivery = state.deliveries.find((d) => d.preparationId === item.preparationId);
    if (
      !request ||
      !preparation ||
      preparation.requestId !== request.id ||
      preparation.status !== 'prepared' ||
      preparation.baseSha !== item.review.baseSha ||
      delivery?.phase !== 'offered' ||
      delivery.treeSha !== item.treeSha ||
      delivery.headSha !== item.review.headSha ||
      delivery.pullRequest?.number !== item.review.pullRequest ||
      ![request.review, ...request.reviewHistory].some((review) =>
        isDeepStrictEqual(review, item.review),
      )
    )
      throw new Error('Publication is not bound to its validated delivery and review.');
    if (['merging', 'waiting_production'].includes(item.phase) && request.status !== 'publishing')
      throw new Error('Publication lost its worker slot.');
    if (
      ['backport', 'complete'].includes(item.phase) &&
      (request.status !== 'published' || request.publication?.mergeSha !== item.mergeSha)
    )
      throw new Error('Publication lacks production evidence.');
  }
}
