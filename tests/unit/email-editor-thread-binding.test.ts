import { describe, expect, it } from 'vitest';
import { signedBodyRequest, requestReference } from '../../scripts/email-editor/thread-binding.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import { parseIncomingMessage } from '../../scripts/email-editor/schema.ts';
import { received, requestId, testContext } from '../fixtures/email-editor.ts';
import { simulationPolicy, simulatedMessage } from '../../scripts/email-editor/simulation.ts';

describe('signed body thread binding', () => {
  it('only accepts a reference belonging to the authenticated participant', () => {
    const state = received(testContext());
    const text = requestReference(requestId(state));
    expect(signedBodyRequest(text, 'Respuesta.', 'editor@example.test', state)).toBe(
      requestId(state),
    );
    expect(signedBodyRequest(text, 'Respuesta.', 'other@example.test', state)).toBeNull();
    expect(signedBodyRequest(undefined, null, 'editor@example.test', state)).toBeNull();
    expect(
      signedBodyRequest('Referencia JARVIS: unknown', 'Respuesta.', 'editor@example.test', state),
    ).toBeNull();
  });
  it('rejects ambiguous quoted references instead of selecting the first', () => {
    const context = testContext();
    let state = received(context);
    state = receiveMessage(
      state,
      simulatedMessage(2, { messageId: '<second@example.test>' }),
      simulationPolicy,
      context,
    );
    const text = state.requests.map((request) => requestReference(request.id)).join('\n');
    expect(() => signedBodyRequest(text, 'Respuesta.', 'editor@example.test', state)).toThrow(
      'Ambiguous',
    );
  });
  it('does not combine an unsigned route with a verified body route', () => {
    expect(() =>
      parseIncomingMessage({
        ...simulatedMessage(1),
        threadRequestId: 'fixture-1',
        inReplyTo: '<untrusted@example.test>',
      }),
    ).toThrow();
    const state = received(testContext());
    expect(() =>
      receiveMessage(
        state,
        { ...simulatedMessage(2), threadRequestId: 'unknown', references: [], inReplyTo: null },
        simulationPolicy,
        testContext(),
      ),
    ).toThrow('unknown request');
  });
});
