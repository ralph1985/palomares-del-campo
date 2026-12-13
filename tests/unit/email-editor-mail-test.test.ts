import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorStore } from '../../scripts/email-editor/store.ts';
import { runMailTest } from '../../scripts/email-editor/mail-test.ts';
import type { HeaderSnapshot, MailboxSnapshot } from '../../scripts/email-editor/mail-types.ts';
import { maximumMailBytes } from '../../scripts/email-editor/mail-types.ts';
import { transition, update } from '../../scripts/email-editor/core.ts';
import { mailConfig, rawHeaders, rawMail } from '../fixtures/email-editor-mail.ts';
import { received, testContext } from '../fixtures/email-editor.ts';
import type { OutgoingMessage } from '../../scripts/email-editor/types.ts';
import {
  queueRequest,
  startEditing,
  markChecking,
  offerPreview,
} from '../../scripts/email-editor/workflow.ts';
import { simulationPreview } from '../../scripts/email-editor/simulation.ts';

let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'mail-test-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});

async function harness(sendEnabled = false) {
  const config = { ...mailConfig(), sendEnabled, stateDirectory: path.join(temporary, 'state') };
  const store = await EditorStore.open(config.stateDirectory);
  const mailbox: MailboxSnapshot = { readOnly: true, uidNext: 11, uidValidity: 1 };
  const sources = new Map<number, Buffer>();
  const metadata: HeaderSnapshot[] = [];
  const inbox = {
    open: vi.fn(async () => ({ ...mailbox })),
    headers: vi.fn(async (lower: number, upper: number) =>
      metadata.filter((item) => item.uid >= lower && item.uid <= upper),
    ),
    source: vi.fn(async (uid: number) => sources.get(uid) ?? null),
    close: vi.fn(async () => undefined),
  };
  const send = vi.fn<(message: OutgoingMessage) => Promise<void>>(async () => undefined);
  const context = testContext();
  const run = (operation: 'initialize' | 'poll' = 'poll') =>
    runMailTest(operation, store, config, inbox, send, context);
  const add = (uid: number, raw = rawMail({ uid })) => {
    sources.set(uid, raw);
    metadata.push({ uid, size: raw.byteLength, headers: rawHeaders(raw) });
    mailbox.uidNext = Math.max(mailbox.uidNext, uid + 1);
  };
  return { config, store, mailbox, sources, metadata, inbox, send, run, add, context };
}

describe('controlled IMAP/SMTP test cycle', () => {
  it('admits a second allowed sender only in worker mode and preserves history after revocation', async () => {
    const h = await harness(true);
    h.config.mode = 'worker';
    await h.run('initialize');
    h.add(11, rawMail({ uid: 11, from: 'Other <other@example.test>' }));
    expect((await h.run()).admitted).toBe(1);
    expect((await h.store.read()).requests[0]?.participant).toBe('other@example.test');
    expect(h.send.mock.calls[0]?.[0].to).toBe('other@example.test');
    h.config.policy.allowedSenders = ['editor@example.test'];
    h.add(12, rawMail({ uid: 12, from: 'Other <other@example.test>' }));
    expect((await h.run()).admitted).toBe(0);
    expect((await h.store.read()).requests).toHaveLength(1);
    h.config.mode = 'prepare';
    await expect(h.run()).rejects.toThrow('exclusivo');
  });
  it('continues polling while a preparation Preview awaits approval without publishing', async () => {
    const h = await harness();
    h.config.mode = 'prepare';
    await h.run('initialize');
    h.add(11);
    await h.run();
    const request = (await h.store.read()).requests[0];
    if (!request) throw new Error('Missing fixture.');
    await h.store.transact((state) =>
      offerPreview(
        markChecking(
          startEditing(queueRequest(state, request.id, h.context), request.id, h.context),
          request.id,
          '<mail-11@example.test>',
          h.context,
        ),
        request.id,
        '<mail-11@example.test>',
        simulationPreview,
        'Borrador.',
        h.context,
      ),
    );
    expect((await h.run()).admitted).toBe(0);
    expect((await h.store.read()).requests[0]?.status).toBe('awaiting_approval');
    expect((await h.store.read()).requests[0]?.publication).toBeNull();
    h.config.mode = 'mail-test';
    await expect(h.run()).rejects.toThrow('exclusivo');
    h.config.mode = 'prepare';
    await h.store.transact((state) =>
      update(state, (draft) => {
        const current = draft.requests[0];
        if (!current?.review) throw new Error('Missing reviewed fixture.');
        current.review.approvedBy = '<mail-11@example.test>';
        current.review.consumed = true;
        transition(current, 'publishing', 'approval-consumed', h.context);
      }),
    );
    expect((await h.run()).admitted).toBe(0);
    expect((await h.store.read()).requests[0]?.status).toBe('publishing');
    await h.store.transact((state) =>
      update(state, (draft) => {
        const current = draft.requests[0];
        if (!current) throw new Error('Missing fixture.');
        transition(current, 'published', 'production-verified', h.context);
        current.publication = {
          mergeSha: 'c'.repeat(40),
          productionSha: 'c'.repeat(40),
          url: 'https://site.example.test/',
        };
      }),
    );
    expect((await h.run()).admitted).toBe(0);
    expect((await h.store.read()).requests[0]?.status).toBe('published');
    h.config.mode = 'mail-test';
    await expect(h.run()).rejects.toThrow('exclusivo');
  });
  it('receives real preparation inputs without demo questions and keeps polling during editing', async () => {
    const h = await harness();
    h.config.mode = 'prepare';
    await h.run('initialize');
    h.add(11);
    expect((await h.run()).admitted).toBe(1);
    let state = await h.store.read();
    const request = state.requests[0];
    if (!request) throw new Error('Missing fixture.');
    expect(request.status).toBe('received');
    expect(state.outbox).toHaveLength(1);
    await h.store.transact((current) =>
      startEditing(queueRequest(current, request.id, h.context), request.id, h.context),
    );
    h.add(
      12,
      rawMail({ uid: 12, body: 'Mejor cambia el título.', inReplyTo: '<mail-11@example.test>' }),
    );
    expect((await h.run()).admitted).toBe(1);
    state = await h.store.read();
    expect(state.requests[0]?.messages).toHaveLength(2);
    expect(state.requests[0]?.status).toBe('received');
    expect(state.outbox).toHaveLength(1);
    expect(h.send).not.toHaveBeenCalled();
    h.config.mode = 'mail-test';
    await h.store.transact((current) =>
      startEditing(queueRequest(current, request.id, h.context), request.id, h.context),
    );
    await expect(h.run()).rejects.toThrow('exclusivo');
  });
  it('initializes at UIDNEXT without downloading or acknowledging history and never resets an initialized cursor', async () => {
    const h = await harness();
    await expect(h.run()).rejects.toThrow('Inicializa');
    expect(h.inbox.open).not.toHaveBeenCalled();
    const report = await h.run('initialize');
    expect(report.initialized).toBe(true);
    expect((await h.store.read()).mailbox?.lastUid).toBe(10);
    expect(h.inbox.headers).not.toHaveBeenCalled();
    expect(h.inbox.source).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    await expect(h.run('initialize')).rejects.toThrow('estado vacío');
    expect((await h.run()).inspected).toBe(0);
  });

  it('persists an admitted message with raw attachments and replies in the original thread', async () => {
    const h = await harness(true);
    await h.run('initialize');
    const raw = rawMail({
      uid: 11,
      contentType: 'multipart/mixed; boundary=example-boundary',
      body: [
        '--example-boundary',
        'Content-Type: text/plain',
        '',
        'Cambiar el telefono.',
        '--example-boundary',
        'Content-Type: image/png',
        'Content-Disposition: attachment; filename="photo.png"',
        'Content-Transfer-Encoding: base64',
        '',
        'aW1hZ2UtZml4dHVyZQ==',
        '--example-boundary--',
      ].join('\r\n'),
    });
    h.add(11, raw);
    const report = await h.run();
    expect(report).toMatchObject({ admitted: 1, sent: 2, skipped: 0, uncertain: 0 });
    const state = await h.store.read();
    const hash = state.requests[0]?.messages[0]?.sourceHash;
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(await fs.readFile(path.join(h.config.stateDirectory, 'sources', `${hash}.eml`))).toEqual(
      raw,
    );
    expect(state.requests[0]?.status).toBe('clarifying');
    expect(state.outbox.every((message) => message.status === 'sent')).toBe(true);
    expect(h.send.mock.calls[0]?.[0]).toMatchObject({
      to: 'editor@example.test',
      inReplyTo: '<mail-11@example.test>',
    });
    expect(h.send.mock.calls[0]?.[0].messageId).toMatch(/@example.test>$/);
    const before = state.revision;
    expect((await h.run()).admitted).toBe(0);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect((await h.store.read()).revision).toBe(before);
  });

  it('records a reply under the same request and keeps publication disabled', async () => {
    const h = await harness();
    await h.run('initialize');
    h.add(11);
    await h.run();
    const parent = (await h.store.read()).outbox.at(-1)?.messageId;
    if (!parent) throw new Error('Missing reply reference.');
    h.add(
      12,
      rawMail({
        uid: 12,
        subject: 'Re: Respuesta',
        body: 'En la ficha de servicios.',
        inReplyTo: parent,
      }),
    );
    expect((await h.run()).admitted).toBe(1);
    const state = await h.store.read();
    expect(state.requests).toHaveLength(1);
    expect(state.requests[0]?.messages).toHaveLength(2);
    expect(state.outbox.at(-1)?.text).toContain('mismo hilo');
    expect(state.outbox.at(-1)?.text).not.toContain('¿');
    expect(state.requests[0]?.history.at(-1)?.reason).toBe('mail-test-reply-confirmed');
    expect(state.requests[0]?.review).toBeNull();
    expect(h.send).not.toHaveBeenCalled();
    h.add(
      13,
      rawMail({
        uid: 13,
        subject: 'Re: Respuesta',
        body: `APROBAR ${'a'.repeat(32)}`,
        inReplyTo: parent,
      }),
    );
    await h.run();
    expect((await h.store.read()).requests[0]?.status).toBe('clarifying');
    expect((await h.store.read()).requests[0]?.publication).toBeNull();
  });

  it('does not fetch bodies of other mail and advances over UID gaps', async () => {
    const h = await harness();
    await h.run('initialize');
    h.add(11, rawMail({ uid: 11, from: 'intruder@example.test' }));
    h.add(14, rawMail({ uid: 14, subject: 'Correo personal' }));
    h.add(19);
    const last = h.metadata.at(-1);
    if (!last) throw new Error('Missing metadata.');
    last.size = maximumMailBytes + 1;
    const report = await h.run();
    expect(report).toMatchObject({ inspected: 3, admitted: 0, skipped: 3 });
    expect(h.inbox.source).not.toHaveBeenCalled();
    expect((await h.store.read()).mailbox?.lastUid).toBe(19);
    expect(await fs.readdir(h.config.stateDirectory)).not.toContain('sources');
  });

  it('ignores the mailbox copy of its own response instead of starting a reply loop', async () => {
    const h = await harness();
    await h.run('initialize');
    h.add(
      11,
      rawMail({
        uid: 11,
        from: h.config.policy.ownAddress,
        extraHeaders: ['Auto-Submitted: auto-replied'],
        body: 'JARVIS: copia del acuse.',
      }),
    );
    expect((await h.run()).admitted).toBe(0);
    expect(h.inbox.source).not.toHaveBeenCalled();
    expect((await h.store.read()).outbox).toEqual([]);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('stops on an uncertain SMTP result and does not resend after restart', async () => {
    const h = await harness(true);
    await h.run('initialize');
    h.add(11);
    h.send.mockRejectedValueOnce(new Error('Uncertain SMTP acceptance'));
    expect((await h.run()).uncertain).toBe(1);
    const state = await h.store.read();
    expect(state.outbox[0]?.status).toBe('uncertain');
    expect(state.outbox[1]?.status).toBe('pending');
    expect((await h.run()).uncertain).toBe(1);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('fails closed on UIDVALIDITY change, missing trust and a non-read-only session', async () => {
    const h = await harness();
    await h.run('initialize');
    h.config.authHeadersVerified = false;
    await expect(h.run()).rejects.toThrow('autenticación');
    h.config.authHeadersVerified = true;
    h.mailbox.uidValidity = 2;
    await expect(h.run()).rejects.toThrow('UIDVALIDITY');
    h.mailbox.uidValidity = 1;
    h.mailbox.readOnly = false;
    await expect(h.run()).rejects.toThrow('read-only');
    h.mailbox.readOnly = true;
    h.mailbox.uidNext = 10;
    await expect(h.run()).rejects.toThrow('UIDNEXT');
    expect(h.send).not.toHaveBeenCalled();
    expect((await h.store.read()).mailbox?.lastUid).toBe(10);
  });

  it('rejects simulation or another account state and releases its session lease on error', async () => {
    const h = await harness();
    await h.store.transact(() => received(testContext()));
    await expect(h.run()).rejects.toThrow('exclusivo');
    expect(await fs.readdir(h.config.stateDirectory)).not.toContain('mail-session.lock');
  });

  it('does not advance the cursor if downloading the source fails', async () => {
    const h = await harness();
    await h.run('initialize');
    h.add(11);
    h.inbox.source.mockRejectedValueOnce(new Error('Connection lost'));
    await expect(h.run()).rejects.toThrow('Connection lost');
    expect((await h.store.read()).mailbox?.lastUid).toBe(10);
    expect(h.inbox.close).toHaveBeenCalledTimes(2);
    expect((await h.run()).admitted).toBe(1);
  });

  it('skips vanished, oversized or changed bodies without creating a request', async () => {
    const h = await harness();
    await h.run('initialize');
    h.add(11);
    h.add(12);
    h.add(13);
    h.sources.delete(11);
    h.sources.set(12, Buffer.alloc(maximumMailBytes + 1));
    h.sources.set(13, rawMail({ uid: 13, from: 'intruder@example.test' }));
    expect((await h.run()).skipped).toBe(3);
    expect((await h.store.read()).requests).toEqual([]);
  });

  it('limits each scan to a finite UID window and refuses inconsistent metadata', async () => {
    const h = await harness();
    await h.run('initialize');
    h.mailbox.uidNext = 1_000;
    expect((await h.run()).caughtUp).toBe(false);
    expect(h.inbox.headers).toHaveBeenCalledWith(11, 260);
    expect((await h.store.read()).mailbox?.lastUid).toBe(260);
    h.inbox.headers.mockResolvedValueOnce([{ uid: 2, size: 1, headers: Buffer.alloc(0) }]);
    await expect(h.run()).rejects.toThrow('metadata');
    h.inbox.headers.mockResolvedValueOnce(
      Array.from({ length: 251 }, (_, index) => ({
        uid: index + 261,
        size: 1,
        headers: Buffer.alloc(0),
      })),
    );
    await expect(h.run()).rejects.toThrow('range limit');
  });

  it('reconciles an interrupted send and detects an account configuration change', async () => {
    const h = await harness();
    await h.run('initialize');
    h.add(11);
    await h.run();
    await h.store.transact((state) =>
      update(state, (draft) => {
        const message = draft.outbox[0];
        if (!message) throw new Error('Missing message.');
        message.status = 'in_flight';
      }),
    );
    expect((await h.run()).uncertain).toBe(1);
    h.config.account = 'another-account';
    await expect(h.run()).rejects.toThrow('exclusivo');
  });
});
