import { describe, expect, it } from 'vitest';
import { receiveMessage, parseApproval } from '../../scripts/email-editor/inbox.ts';
import { emptyState } from '../../scripts/email-editor/types.ts';
import { simulatedMessage, simulationPolicy } from '../../scripts/email-editor/simulation.ts';
import { askQuestion } from '../../scripts/email-editor/workflow.ts';
import {
  latestCode,
  previewReady,
  received,
  reply,
  requestId,
  testContext,
} from '../fixtures/email-editor.ts';

describe('editor inbox admission and threads', () => {
  it('atomically records the request, receipt and stable threaded acknowledgement', () => {
    const initial = emptyState();
    const state = receiveMessage(initial, simulatedMessage(1), simulationPolicy, testContext());
    expect(initial).toEqual(emptyState());
    expect(state.requests[0]?.status).toBe('received');
    expect(state.receipts[0]?.requestId).toBe(requestId(state));
    expect(state.outbox[0]).toMatchObject({
      to: simulationPolicy.allowedSenders[0],
      inReplyTo: '<simulation-1@example.test>',
      status: 'pending',
    });
    expect(state.outbox[0]?.messageId).toMatch(/^<fixture-\d+@email-editor.invalid>$/);
  });

  it.each([
    { from: ['outsider@example.test'] },
    { from: [] },
    { from: ['editor@example.test', 'other@example.test'] },
    { from: ['editor@example.test.attacker.test'] },
    { from: ['worker@example.test'] },
    { authenticated: false },
    { automatic: true },
    { subject: 'Otro correo' },
    { subject: '[WEB] Petición' },
  ])('does not answer or retain bodies of unadmitted messages: %j', (overrides) => {
    const state = receiveMessage(
      emptyState(),
      simulatedMessage(1, overrides),
      simulationPolicy,
      testContext(),
    );
    expect(state.requests).toEqual([]);
    expect(state.outbox).toEqual([]);
    expect(state.receipts).toHaveLength(1);
    expect(JSON.stringify(state)).not.toContain('Cambiar el teléfono');
  });

  it('deduplicates delivery replay and records a reindexed UID without repeating acknowledgement', () => {
    const context = testContext();
    const state = received(context);
    expect(receiveMessage(state, simulatedMessage(1), simulationPolicy, context)).toEqual(state);
    const reindexed = receiveMessage(
      state,
      simulatedMessage(42, {
        messageId: '<simulation-1@example.test>',
        uidValidity: 2,
      }),
      simulationPolicy,
      context,
    );
    expect(reindexed.requests).toEqual(state.requests);
    expect(reindexed.outbox).toEqual(state.outbox);
    expect(reindexed.receipts).toHaveLength(2);
  });

  it('fails closed on conflicting delivery or Message-ID content', () => {
    const context = testContext();
    const state = received(context);
    expect(() =>
      receiveMessage(
        state,
        simulatedMessage(1, { subject: 'Conflicting' }),
        simulationPolicy,
        context,
      ),
    ).toThrow('Delivery identity');
    expect(() =>
      receiveMessage(
        state,
        simulatedMessage(2, {
          messageId: '<simulation-1@example.test>',
          subject: 'Conflicting',
        }),
        simulationPolicy,
        context,
      ),
    ).toThrow('Message-ID');
  });

  it('asks and incorporates clarification using the outgoing ID even if the subject changes', () => {
    const context = testContext();
    let state = received(context);
    state = askQuestion(state, requestId(state), '¿Qué teléfono?', context);
    const message = reply(state, 2, 'El teléfono de prueba.');
    state = receiveMessage(state, message, simulationPolicy, context);
    expect(state.requests).toHaveLength(1);
    expect(state.requests[0]?.messages).toHaveLength(2);
    expect(state.requests[0]?.status).toBe('received');
    expect(state.outbox).toHaveLength(2);
  });

  it('uses References when In-Reply-To is absent', () => {
    const context = testContext();
    const state = received(context);
    const result = receiveMessage(
      state,
      reply(state, 2, 'Una corrección.', {
        inReplyTo: null,
        references: ['<simulation-1@example.test>'],
      }),
      simulationPolicy,
      context,
    );
    expect(result.requests[0]?.messages).toHaveLength(2);
  });

  it('does not allow another authorized sender to take over an existing conversation', () => {
    const context = testContext();
    const state = received(context);
    const result = receiveMessage(
      state,
      reply(state, 2, 'Cambiarlo todo.', {
        from: ['other@example.test'],
        subject: '[WEB PALOMARES] Cambio',
      }),
      { ...simulationPolicy, allowedSenders: ['editor@example.test', 'other@example.test'] },
      context,
    );
    expect(result.requests).toEqual(state.requests);
    expect(result.outbox).toEqual(state.outbox);
    expect(result.receipts.at(-1)?.requestId).toBeNull();
  });

  it('rejects references spanning unrelated requests', () => {
    const context = testContext();
    const state = receiveMessage(received(context), simulatedMessage(2), simulationPolicy, context);
    expect(() =>
      receiveMessage(
        state,
        simulatedMessage(3, {
          inReplyTo: null,
          references: ['<simulation-1@example.test>', '<simulation-2@example.test>'],
        }),
        simulationPolicy,
        context,
      ),
    ).toThrow('Ambiguous');
  });

  it('revalidates authorization on replies and does not acknowledge the rejected reply', () => {
    const context = testContext();
    const state = received(context);
    const result = receiveMessage(
      state,
      reply(state, 2, 'Algo.', { authenticated: false }),
      simulationPolicy,
      context,
    );
    expect(result.requests).toEqual(state.requests);
    expect(result.outbox).toEqual(state.outbox);
  });
});

describe('editor approvals', () => {
  it.each([
    null,
    '',
    'ok',
    '> APROBAR ' + 'a'.repeat(32),
    'APROBAR ' + 'a'.repeat(32) + '\nFirma',
    '<p>APROBAR ' + 'a'.repeat(32) + '</p>',
    'APROBAR invalid',
    'aprobar ' + 'a'.repeat(32),
  ])('does not parse ambiguous or nonexact approval: %s', (body) =>
    expect(parseApproval(body)).toBeNull(),
  );

  it('records approval intent without starting a publication', () => {
    const context = testContext();
    const state = previewReady(context);
    const message = reply(state, 2, `APROBAR ${latestCode(state)}`);
    const result = receiveMessage(state, message, simulationPolicy, context);
    expect(result.requests[0]?.review).toMatchObject({
      approvedBy: message.messageId,
      consumed: false,
    });
    expect(result.requests[0]?.status).toBe('awaiting_approval');
  });

  it('does not approve from a code embedded in quoted history', () => {
    const context = testContext();
    const state = previewReady(context);
    const result = receiveMessage(
      state,
      reply(state, 2, `> APROBAR ${latestCode(state)}`, { newText: null }),
      simulationPolicy,
      context,
    );
    expect(result.requests[0]?.review?.approvedBy).toBeNull();
    expect(result.requests[0]?.status).toBe('awaiting_approval');
    expect(result.outbox).toHaveLength(state.outbox.length + 1);
  });

  it('rejects stale codes and malformed commands without treating them as editing instructions', () => {
    const context = testContext();
    const state = previewReady(context);
    for (const command of [`APROBAR ${'f'.repeat(32)}`, 'APROBAR invalid']) {
      const result = receiveMessage(state, reply(state, 2, command), simulationPolicy, context);
      expect(result.requests[0]?.review?.approvedBy).toBeNull();
      expect(result.requests[0]?.status).toBe('awaiting_approval');
    }
  });

  it('invalidates an approved review when a correction follows before publication', () => {
    const context = testContext();
    let state = previewReady(context);
    state = receiveMessage(
      state,
      reply(state, 2, `APROBAR ${latestCode(state)}`),
      simulationPolicy,
      context,
    );
    state = receiveMessage(
      state,
      reply(state, 3, 'Espera: utiliza otro teléfono.'),
      simulationPolicy,
      context,
    );
    expect(state.requests[0]?.review).toBeNull();
    expect(state.requests[0]?.reviewHistory[0]?.approvedBy).toBe('<simulation-2@example.test>');
    expect(state.requests[0]?.status).toBe('received');
  });

  it('keeps a review when the reply contains no new content', () => {
    const context = testContext();
    const state = previewReady(context);
    const result = receiveMessage(state, reply(state, 2, ''), simulationPolicy, context);
    expect(result.requests[0]?.review).toEqual(state.requests[0]?.review);
  });
});
