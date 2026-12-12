import { describe, expect, it } from 'vitest';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import {
  simulatedMessage,
  simulationPolicy,
  simulationPreview,
  runSimulation,
} from '../../scripts/email-editor/simulation.ts';
import {
  askQuestion,
  authorizePublication,
  blockRequest,
  markChecking,
  markPublished,
  offerPreview,
  queueRequest,
  startEditing,
} from '../../scripts/email-editor/workflow.ts';
import {
  beginDelivery,
  confirmDelivery,
  recoverInterruptedDeliveries,
  retryDeliveryAfterReconciliation,
} from '../../scripts/email-editor/outbox.ts';
import { emptyState } from '../../scripts/email-editor/types.ts';
import { enqueue, getRequest, systemContext } from '../../scripts/email-editor/core.ts';
import {
  latestCode,
  previewReady,
  received,
  reply,
  requestId,
  testContext,
} from '../fixtures/email-editor.ts';

const production = {
  headSha: simulationPreview.headSha,
  mergeSha: 'c'.repeat(40),
  productionSha: 'c'.repeat(40),
  ready: true,
  url: 'https://site.example.test/',
};

describe('editor workflow', () => {
  it('requires ordered transitions and does not mutate the source on failure', () => {
    const context = testContext();
    const state = received(context);
    const id = requestId(state);
    expect(() => startEditing(state, id, context)).toThrow('not valid');
    expect(() => markChecking(state, id, '<simulation-1@example.test>', context)).toThrow(
      'not valid',
    );
    expect(() => queueRequest(state, 'unknown', context)).toThrow('Unknown');
    expect(state.requests[0]?.status).toBe('received');
    const queued = queueRequest(state, id, context);
    expect(() => askQuestion(queued, id, '', context)).toThrow('nonempty');
  });

  it('does not request approval until checks and an accessible Preview exist', () => {
    const context = testContext();
    let state = received(context);
    const id = requestId(state);
    state = markChecking(
      startEditing(queueRequest(state, id, context), id, context),
      id,
      '<simulation-1@example.test>',
      context,
    );
    for (const flags of [
      { checksPassed: false },
      { previewAccessible: false },
      { pullRequestOpen: false },
    ]) {
      expect(() =>
        offerPreview(
          state,
          id,
          '<simulation-1@example.test>',
          { ...simulationPreview, ...flags },
          'Resumen.',
          context,
        ),
      ).toThrow('required');
    }
    expect(() =>
      offerPreview(state, id, '<simulation-1@example.test>', simulationPreview, '', context),
    ).toThrow('nonempty');
    expect(state.requests[0]?.status).toBe('checking');
  });

  it('consumes an authorized approval once and requires matching production evidence', () => {
    const context = testContext();
    let state = previewReady(context);
    const id = requestId(state);
    expect(() =>
      authorizePublication(state, id, simulationPreview, simulationPolicy, context),
    ).toThrow('authorization');
    state = receiveMessage(
      state,
      reply(state, 2, `APROBAR ${latestCode(state)}`),
      simulationPolicy,
      context,
    );
    expect(() =>
      authorizePublication(
        state,
        id,
        simulationPreview,
        {
          ...simulationPolicy,
          allowedSenders: ['someone@example.test'],
        },
        context,
      ),
    ).toThrow('authorization');
    state = authorizePublication(state, id, simulationPreview, simulationPolicy, context);
    expect(state.requests[0]?.review?.consumed).toBe(true);
    expect(() =>
      authorizePublication(state, id, simulationPreview, simulationPolicy, context),
    ).toThrow('not valid');
    for (const evidence of [
      { ...production, ready: false },
      { ...production, headSha: 'd'.repeat(40) },
      { ...production, productionSha: 'd'.repeat(40) },
    ]) {
      expect(() => markPublished(state, id, evidence, context)).toThrow('does not match');
    }
    state = markPublished(state, id, production, context);
    expect(state.requests[0]?.status).toBe('published');
    expect(state.requests[0]?.publication?.productionSha).toBe(production.mergeSha);
    expect(state.outbox.at(-1)?.text).toContain(production.url);
    expect(() => markPublished(state, id, production, context)).toThrow('not valid');
  });

  it.each([
    { baseSha: 'd'.repeat(40) },
    { headSha: 'd'.repeat(40) },
    { pullRequest: 2 },
    { deploymentId: 'different' },
    { previewUrl: 'https://other.example.test/' },
  ])('invalidates approval when the reviewed snapshot changes: %j', (overrides) => {
    const context = testContext();
    let state = previewReady(context);
    const id = requestId(state);
    state = receiveMessage(
      state,
      reply(state, 2, `APROBAR ${latestCode(state)}`),
      simulationPolicy,
      context,
    );
    state = authorizePublication(
      state,
      id,
      { ...simulationPreview, ...overrides },
      simulationPolicy,
      context,
    );
    expect(state.requests[0]?.status).toBe('queued');
    expect(state.requests[0]?.review).toBeNull();
    expect(state.outbox.at(-1)?.text).toContain('nueva orden de aprobación');
  });

  it('issues a new code and version after iteration and rejects the previous approval', () => {
    const context = testContext();
    let state = previewReady(context);
    const id = requestId(state);
    const oldCode = latestCode(state);
    state = receiveMessage(state, reply(state, 2, 'Otro teléfono.'), simulationPolicy, context);
    state = markChecking(
      startEditing(queueRequest(state, id, context), id, context),
      id,
      '<simulation-2@example.test>',
      context,
    );
    state = offerPreview(
      state,
      id,
      '<simulation-2@example.test>',
      { ...simulationPreview, headSha: 'd'.repeat(40) },
      'Nueva versión.',
      context,
    );
    expect(latestCode(state)).not.toBe(oldCode);
    state = receiveMessage(state, reply(state, 3, `APROBAR ${oldCode}`), simulationPolicy, context);
    expect(state.requests[0]?.version).toBe(2);
    expect(state.requests[0]?.review?.approvedBy).toBeNull();
  });

  it('prevents a stale editing result after new instructions', () => {
    const context = testContext();
    let state = received(context);
    const id = requestId(state);
    state = startEditing(queueRequest(state, id, context), id, context);
    state = receiveMessage(
      state,
      reply(state, 2, 'Cambia también el enlace.'),
      simulationPolicy,
      context,
    );
    expect(() => markChecking(state, id, '<simulation-1@example.test>', context)).toThrow(
      'not valid',
    );
    state = startEditing(queueRequest(state, id, context), id, context);
    expect(() => markChecking(state, id, '<simulation-1@example.test>', context)).toThrow(
      'outdated',
    );
    state = markChecking(state, id, '<simulation-2@example.test>', context);
    expect(() =>
      offerPreview(
        state,
        id,
        '<simulation-1@example.test>',
        simulationPreview,
        'Old result.',
        context,
      ),
    ).toThrow('outdated');
  });

  it('allows only one request to occupy the editing/publication slot', () => {
    const context = testContext();
    let state = received(context);
    const id = requestId(state);
    state = receiveMessage(state, simulatedMessage(2), simulationPolicy, context);
    const second = state.requests[1]?.id;
    if (!second) throw new Error('Missing second request.');
    state = queueRequest(queueRequest(state, id, context), second, context);
    state = startEditing(state, id, context);
    expect(() => startEditing(state, second, context)).toThrow('slot');
  });

  it('persists a block reason and notifies the participant and configured administrator', () => {
    const context = testContext();
    const state = blockRequest(
      received(context),
      'fixture-1',
      'scope-not-allowed',
      simulationPolicy,
      context,
    );
    expect(state.requests[0]?.status).toBe('blocked');
    expect(state.requests[0]?.history.at(-1)?.reason).toBe('scope-not-allowed');
    expect(state.outbox.at(-1)).toMatchObject({
      to: simulationPolicy.adminAddress,
      audience: 'admin',
    });
    expect(state.outbox.at(-2)?.text).toContain('pendiente de revisión');
    expect(() =>
      blockRequest(state, 'fixture-1', 'Secret value!', simulationPolicy, context),
    ).toThrow('format');
    expect(() => blockRequest(state, 'fixture-1', 'retry', simulationPolicy, context)).toThrow(
      'not valid',
    );
  });

  it('creates a new request for an iteration after publication, leaving previous evidence intact', () => {
    const context = testContext();
    const state = runSimulation(emptyState(), context);
    const next = receiveMessage(
      state,
      reply(state, 4, 'Otra corrección.'),
      simulationPolicy,
      context,
    );
    expect(next.requests).toHaveLength(2);
    expect(next.requests[0]).toEqual(state.requests[0]);
    expect(next.requests[1]?.status).toBe('received');
  });

  it('runs a synthetic full conversation idempotently and rejects a real state directory', () => {
    const state = runSimulation(emptyState());
    expect(state.requests[0]?.status).toBe('published');
    expect(runSimulation(state)).toEqual(state);
    const other = received(testContext());
    const first = other.requests[0]?.messages[0];
    if (!first) throw new Error('Missing message.');
    first.account = 'real';
    expect(() => runSimulation(other)).toThrow('dedicated');
    expect(systemContext.code()).toMatch(/^[a-f0-9]{32}$/);
    expect(systemContext.id()).toMatch(/^[a-f0-9-]+$/);
    expect(Number.isFinite(Date.parse(systemContext.now()))).toBe(true);
    expect(() =>
      enqueue(
        emptyState(),
        { ...getRequest(state, requestId(state)), messages: [] },
        'Text.',
        testContext(),
      ),
    ).toThrow('without');
  });
});

describe('durable outgoing delivery intent', () => {
  it('does not retry a delivery that might already have been accepted by SMTP', () => {
    let state = received(testContext());
    const id = state.outbox[0]?.id;
    if (!id) throw new Error('Missing outgoing message.');
    state = beginDelivery(state, id);
    expect(() => beginDelivery(state, id)).toThrow('Invalid');
    state = recoverInterruptedDeliveries(state);
    expect(state.outbox[0]?.status).toBe('uncertain');
    expect(recoverInterruptedDeliveries(state)).toEqual(state);
    expect(() => beginDelivery(state, id)).toThrow('Invalid');
    const retry = retryDeliveryAfterReconciliation(state, id);
    expect(retry.outbox[0]?.status).toBe('pending');
    const sent = confirmDelivery(state, id);
    expect(sent.outbox[0]?.status).toBe('sent');
    expect(() => confirmDelivery(sent, id)).toThrow('Invalid');
    expect(() => beginDelivery(sent, 'unknown')).toThrow('Invalid');
    expect(confirmDelivery(beginDelivery(retry, id), id).outbox[0]?.status).toBe('sent');
    expect(recoverInterruptedDeliveries(emptyState())).toEqual(emptyState());
  });
});
