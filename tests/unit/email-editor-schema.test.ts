import { describe, expect, it } from 'vitest';
import {
  parseIncomingMessage,
  parsePolicy,
  parseState,
} from '../../scripts/email-editor/schema.ts';
import { simulatedMessage, simulationPolicy } from '../../scripts/email-editor/simulation.ts';
import { emptyState } from '../../scripts/email-editor/types.ts';
import { getRequest } from '../../scripts/email-editor/core.ts';
import { received, previewReady, requestId, testContext } from '../fixtures/email-editor.ts';

describe('editor runtime boundaries', () => {
  it('accepts a round trip through unknown JSON and rejects a missing schema', () => {
    const state = previewReady(testContext());
    const raw: unknown = JSON.parse(JSON.stringify(state));
    expect(parseState(raw)).toEqual(state);
    for (const invalid of [null, [], 42, {}, { ...state, schemaVersion: 2 }]) {
      expect(() => parseState(invalid)).toThrow();
    }
  });

  it('reads legacy snapshots without a mailbox cursor without enabling mail polling', () => {
    const legacy: Record<string, unknown> = { ...emptyState() };
    delete legacy.mailbox;
    expect(parseState(legacy).mailbox).toBeNull();
    expect(() =>
      parseState({
        ...emptyState(),
        mailbox: {
          account: 'test',
          mailbox: 'INBOX',
          uidValidity: 0,
          lastUid: 0,
        },
      }),
    ).toThrow();
    expect(() => parseIncomingMessage({ ...simulatedMessage(1), sourceHash: 'invalid' })).toThrow();
  });

  it.each([
    { uid: 0 },
    { uid: 1.5 },
    { uidValidity: -1 },
    { account: ' ' },
    { mailbox: 4 },
    { from: 'editor@example.test' },
    { from: ['Name <editor@example.test>'] },
    { subject: 'Subject\nBcc: other@example.test' },
    { messageId: 'missing-brackets' },
    { references: [1] },
    { authenticated: 'true' },
    { automatic: null },
    { text: 'a'.repeat(100_001) },
    { newText: 'Not present in the body' },
  ])('rejects malformed or absent normalized mail fields: %j', (overrides) => {
    expect(() => parseIncomingMessage({ ...simulatedMessage(1), ...overrides })).toThrow();
  });

  it('requires an exact nonempty allowlist excluding the worker', () => {
    expect(parsePolicy(simulationPolicy)).toEqual(simulationPolicy);
    for (const allowedSenders of [
      [],
      ['worker@example.test'],
      ['editor@example.test', 'editor@example.test'],
    ]) {
      expect(() => parsePolicy({ ...simulationPolicy, allowedSenders })).toThrow();
    }
  });

  it('rejects corrupted identities, enums and dangling outgoing/receipt references', () => {
    const state = received(testContext());
    const request = getRequest(state, requestId(state));
    const outgoing = state.outbox[0];
    const receipt = state.receipts[0];
    if (!outgoing || !receipt) throw new Error('Missing fixture messages.');
    for (const invalid of [
      { ...state, revision: -1 },
      { ...state, requests: [request, request] },
      { ...state, requests: [{ ...request, status: 'invented' }] },
      { ...state, receipts: [receipt, receipt] },
      { ...state, outbox: [outgoing, outgoing] },
      { ...state, receipts: [{ ...receipt, requestId: 'missing' }] },
      { ...state, outbox: [{ ...outgoing, requestId: 'missing' }] },
      { ...state, outbox: [{ ...outgoing, inReplyTo: '<missing@example.test>' }] },
      { ...state, outbox: [{ ...outgoing, to: 'intruder@example.test' }] },
      { ...state, outbox: [{ ...outgoing, subject: 'Subject\nBcc: malicious' }] },
      { ...state, requests: [{ ...request, participant: 'intruder@example.test' }] },
      { ...state, requests: [{ ...request, messages: [] }] },
      { ...state, requests: [{ ...request, history: [] }] },
      {
        ...state,
        requests: [
          {
            ...request,
            history: [{ at: 'invalid', from: 'received', to: 'received', reason: 'test' }],
          },
        ],
      },
      { ...state, receipts: [] },
    ])
      expect(() => parseState(invalid)).toThrow();
  });

  it('rejects reviews without the correct version, approval or production evidence', () => {
    const state = previewReady(testContext());
    const request = getRequest(state, requestId(state));
    const review = request.review;
    if (!review) throw new Error('Missing review.');
    for (const invalidReview of [
      { ...review, version: 2 },
      { ...review, approvedBy: '<unknown@example.test>' },
      { ...review, baseSha: 'short' },
      { ...review, previewUrl: 'http://example.test/' },
      { ...review, previewUrl: 'https://user:password@example.test/' },
      { ...review, codeHash: 'invalid' },
    ])
      expect(() =>
        parseState({ ...state, requests: [{ ...request, review: invalidReview }] }),
      ).toThrow();
    expect(() => parseState({ ...state, requests: [{ ...request, review: null }] })).toThrow(
      'Missing review',
    );
    const publishing = {
      ...request,
      status: 'publishing',
      history: [
        ...request.history,
        {
          at: '2026-12-12T12:00:00Z',
          from: 'awaiting_approval',
          to: 'publishing',
          reason: 'test',
        },
      ],
    };
    expect(() => parseState({ ...state, requests: [publishing] })).toThrow('consumed approval');
    expect(() =>
      parseState({
        ...state,
        requests: [
          {
            ...request,
            publication: {
              mergeSha: 'a'.repeat(40),
              productionSha: 'b'.repeat(40),
              url: 'https://site.example.test/',
            },
          },
        ],
      }),
    ).toThrow('production evidence');
    expect(parseState(emptyState())).toEqual(emptyState());
  });
});
