import { describe, expect, it } from 'vitest';
import { reconcileMisroutedApproval } from '../../scripts/email-editor/approval-recovery.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import { simulationPolicy, simulatedMessage } from '../../scripts/email-editor/simulation.ts';
import { latestCode, previewReady, requestId, testContext } from '../fixtures/email-editor.ts';

function fixture() {
  const context = testContext();
  const reviewed = previewReady(context);
  const targetId = requestId(reviewed);
  const code = latestCode(reviewed);
  const input = simulatedMessage(2, {
    messageId: '<approval@example.test>',
    inReplyTo: null,
    references: [],
    threadRequestId: null,
    subject: 'Re: [WEB PALOMARES] Prueba',
    text: `APROBAR ${code}\n\n> Conversación anterior.`,
    newText: null,
    sourceHash: 'a'.repeat(64),
  });
  const state = receiveMessage(reviewed, input, simulationPolicy, context);
  const sourceId = state.requests.find((item) => item.id !== targetId)?.id;
  if (!sourceId) throw new Error('Missing fixture.');
  return {
    state,
    sourceId,
    targetId,
    context,
    input: { ...input, threadRequestId: targetId, newText: `APROBAR ${code}` },
  };
}
describe('operator approval routing reconciliation', () => {
  it('associates the same verified source to its reviewed code and cancels the unsent duplicate acknowledgement', () => {
    const f = fixture();
    const next = reconcileMisroutedApproval(
      f.state,
      f.sourceId,
      f.targetId,
      f.input,
      simulationPolicy,
      f.context,
    );
    expect(next.requests).toHaveLength(1);
    expect(next.requests[0]?.messages).toHaveLength(2);
    expect(next.requests[0]?.review?.approvedBy).toBe(f.input.messageId);
    expect(next.requests[0]?.review?.consumed).toBe(false);
    expect(next.outbox.at(-1)?.status).toBe('cancelled');
    expect(next.receipts.at(-1)?.requestId).toBe(f.targetId);
    expect(f.state.requests).toHaveLength(2);
  });
  it.each(['source', 'sender', 'code', 'delivered'] as const)(
    'rejects mismatched %s evidence or an acknowledgement already sent',
    (kind) => {
      const f = fixture();
      if (kind === 'source') f.input.sourceHash = 'b'.repeat(64);
      if (kind === 'sender') f.input.from = ['other@example.test'];
      if (kind === 'code') f.input.newText = `APROBAR ${'f'.repeat(32)}`;
      if (kind === 'delivered') {
        const message = f.state.outbox.at(-1);
        if (message) message.status = 'sent';
      }
      expect(() =>
        reconcileMisroutedApproval(
          f.state,
          f.sourceId,
          f.targetId,
          f.input,
          simulationPolicy,
          f.context,
        ),
      ).toThrow();
    },
  );
});
