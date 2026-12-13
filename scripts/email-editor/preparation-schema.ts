import { parseEditorialDecision } from './editorial-decision.ts';
import type { EditorialPreparation, EditorState } from './types.ts';
import * as v from './validation.ts';
import { parseCodePlan } from './code-plan.ts';

export function parsePreparation(input: unknown): EditorialPreparation {
  const item = v.record(input);
  if (item.engine === undefined && item.codePlan !== undefined)
    throw new Error('Code plan lacks its engine.');
  const id = v.identifier(item.id);
  const branch = v.string(item.branch);
  if (branch !== `automation/web-edit-${id}`) throw new Error('Invalid preparation branch.');
  const preparation: EditorialPreparation = {
    ...(item.engine === undefined
      ? {}
      : {
          engine: v.choice(item.engine, ['code']),
          codePlan: v.nullable(item.codePlan, parseCodePlan),
        }),
    id,
    requestId: v.identifier(item.requestId),
    sourceMessageId: v.messageId(item.sourceMessageId),
    baseSha: v.sha(item.baseSha),
    snapshotDigest: v.digest(item.snapshotDigest),
    branch,
    status: v.choice(item.status, [
      'planning',
      'planned',
      'prepared',
      'clarified',
      'blocked',
      'failed',
      'superseded',
    ]),
    decision: v.nullable(item.decision, parseEditorialDecision),
  };
  const requiredAction = {
    planning: null,
    planned: 'ready',
    prepared: 'ready',
    clarified: 'clarify',
    blocked: 'blocked',
  };
  if (preparation.status in requiredAction) {
    const expected = Object.entries(requiredAction).find(
      ([key]) => key === preparation.status,
    )?.[1];
    if (
      ((preparation.engine === 'code'
        ? preparation.codePlan?.action
        : preparation.decision?.action) ?? null) !== expected
    )
      throw new Error('Invalid preparation decision.');
  }
  if (preparation.engine === 'code' && preparation.decision !== null)
    throw new Error('Mixed preparation engines.');
  return preparation;
}

export function assertPreparationRelationships(state: EditorState): void {
  v.unique(state.preparations.map((preparation) => preparation.id));
  v.unique(
    state.preparations
      .filter((item) => item.status !== 'superseded')
      .map((preparation) => `${preparation.requestId}:${preparation.sourceMessageId}`),
  );
  for (const preparation of state.preparations) {
    const request = state.requests.find((item) => item.id === preparation.requestId);
    if (!request?.messages.some((message) => message.messageId === preparation.sourceMessageId)) {
      throw new Error('Preparation is not bound to an incoming message.');
    }
  }
}
