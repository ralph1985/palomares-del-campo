import type { EditorialDelivery, EditorState } from './types.ts';
import * as v from './validation.ts';

export function parseDelivery(input: unknown): EditorialDelivery {
  const item = v.record(input);
  const delivery: EditorialDelivery = {
    preparationId: v.identifier(item.preparationId),
    phase: v.choice(item.phase, [
      'validating',
      'committing',
      'pushing',
      'opening_pr',
      'waiting_preview',
      'offered',
      'failed',
      'superseded',
    ]),
    treeSha: v.nullable(item.treeSha, v.sha),
    headSha: v.nullable(item.headSha, v.sha),
    pullRequest: v.nullable(item.pullRequest, (input) => {
      const pr = v.record(input);
      const number = v.integer(pr.number, 1);
      const url = v.httpsUrl(pr.url);
      if (url !== `https://github.com/ralph1985/palomares-del-campo/pull/${number}`)
        throw new Error('Invalid delivery PR URL.');
      return { number, url };
    }),
    problemNotified: v.boolean(item.problemNotified),
  };
  if (
    ['committing', 'pushing', 'opening_pr', 'waiting_preview', 'offered'].includes(
      delivery.phase,
    ) &&
    !delivery.treeSha
  )
    throw new Error('Missing validated tree.');
  if (
    ['pushing', 'opening_pr', 'waiting_preview', 'offered'].includes(delivery.phase) &&
    !delivery.headSha
  )
    throw new Error('Missing delivery commit.');
  if (['waiting_preview', 'offered'].includes(delivery.phase) && !delivery.pullRequest)
    throw new Error('Missing delivery PR.');
  return delivery;
}

export function assertDeliveryRelationships(state: EditorState): void {
  v.unique(state.deliveries.map((delivery) => delivery.preparationId));
  for (const delivery of state.deliveries) {
    if (!state.preparations.some((preparation) => preparation.id === delivery.preparationId))
      throw new Error('Delivery has no preparation.');
  }
}
