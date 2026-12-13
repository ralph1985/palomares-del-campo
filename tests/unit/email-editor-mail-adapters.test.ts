import type { ImapFlow, ImapFlowOptions } from 'imapflow';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createTestInbox, imapOptions } from '../../scripts/email-editor/imap.ts';
import { createTestSender, smtpOptions, testMailPayload } from '../../scripts/email-editor/smtp.ts';
import { maximumMailBytes } from '../../scripts/email-editor/mail-types.ts';
import { mailConfig, rawMail } from '../fixtures/email-editor-mail.ts';
import { received, testContext } from '../fixtures/email-editor.ts';

const mocks = vi.hoisted(() => ({
  imapOptions: vi.fn<(options: ImapFlowOptions) => void>(),
  connect: vi.fn<ImapFlow['connect']>(),
  mailboxOpen: vi.fn<ImapFlow['mailboxOpen']>(),
  fetchAll: vi.fn<ImapFlow['fetchAll']>(),
  fetchOne: vi.fn<ImapFlow['fetchOne']>(),
  close: vi.fn<() => void>(),
  on: vi.fn<(name: string, handler: () => void) => void>(),
  sendMail: vi.fn<(message: unknown) => Promise<unknown>>(),
  smtpClose: vi.fn<() => void>(),
  transport: vi.fn<(options: unknown) => void>(),
}));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    constructor(options: ImapFlowOptions) {
      mocks.imapOptions(options);
    }
    on = mocks.on;
    connect = mocks.connect;
    mailboxOpen = mocks.mailboxOpen;
    fetchAll = mocks.fetchAll;
    fetchOne = mocks.fetchOne;
    close = mocks.close;
  },
}));
vi.mock('nodemailer', () => ({
  default: {
    createTransport: (options: unknown) => {
      mocks.transport(options);
      return { sendMail: mocks.sendMail, close: mocks.smtpClose };
    },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.connect.mockResolvedValue(undefined);
  mocks.mailboxOpen.mockResolvedValue({
    path: 'INBOX',
    delimiter: '/',
    flags: new Set(),
    exists: 1,
    uidNext: 2,
    uidValidity: 1n,
    readOnly: true,
  });
  mocks.sendMail.mockResolvedValue({
    accepted: ['editor@example.test', 'worker@example.test'],
    rejected: [],
  });
});
afterEach(() => vi.useRealTimers());

function outgoing() {
  const message = received(testContext()).outbox[0];
  if (!message) throw new Error('Missing fixture message.');
  return { ...message, messageId: '<smtp-fixture@example.test>' };
}

describe('read-only IMAP adapter', () => {
  it('enforces TLS, disables private logs and fetches with UIDs and without flag mutations', async () => {
    const config = mailConfig();
    expect(imapOptions(config)).toMatchObject({
      secure: true,
      logger: false,
      tls: { rejectUnauthorized: true },
      maxLiteralSize: maximumMailBytes,
    });
    const inbox = createTestInbox(config);
    expect(await inbox.open()).toEqual({ uidValidity: 1, uidNext: 2, readOnly: true });
    expect(mocks.mailboxOpen).toHaveBeenCalledWith('INBOX', { readOnly: true });
    const raw = rawMail();
    mocks.fetchAll.mockResolvedValueOnce([
      {
        seq: 1,
        uid: 3,
        size: raw.byteLength,
        headers: Buffer.from('From: editor@example.test\r\n'),
      },
    ]);
    expect(await inbox.headers(2, 5)).toHaveLength(1);
    expect(mocks.fetchAll).toHaveBeenCalledWith(
      '2:5',
      { headers: true, size: true },
      { uid: true },
    );
    mocks.fetchOne.mockResolvedValueOnce({ seq: 1, uid: 3, source: raw });
    expect(await inbox.source(3)).toEqual(raw);
    expect(mocks.fetchOne).toHaveBeenCalledWith(
      '3',
      { source: { start: 0, maxLength: maximumMailBytes + 1 } },
      { uid: true },
    );
    await inbox.close();
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it('handles vanished messages, absent fields and an omitted read-only confirmation', async () => {
    const inbox = createTestInbox(mailConfig());
    mocks.mailboxOpen.mockResolvedValueOnce({
      path: 'INBOX',
      delimiter: '/',
      flags: new Set(),
      exists: 1,
      uidNext: 2,
      uidValidity: 1n,
    });
    expect((await inbox.open()).readOnly).toBe(false);
    mocks.fetchAll.mockResolvedValueOnce([{ seq: 1, uid: 1 }]);
    await expect(inbox.headers(1, 1)).rejects.toThrow('headers');
    mocks.fetchAll.mockResolvedValueOnce([{ seq: 1, uid: 1, headers: Buffer.alloc(0) }]);
    await expect(inbox.headers(1, 1)).rejects.toThrow('integer');
    mocks.fetchOne.mockResolvedValueOnce(false);
    expect(await inbox.source(1)).toBeNull();
    mocks.fetchOne.mockResolvedValueOnce({ seq: 1, uid: 1 });
    await expect(inbox.source(1)).rejects.toThrow('source');
    await inbox.close();
  });

  it('closes the client when its overall deadline expires', async () => {
    vi.useFakeTimers();
    const inbox = createTestInbox(mailConfig());
    await inbox.open();
    await vi.advanceTimersByTimeAsync(90_001);
    expect(mocks.close).toHaveBeenCalledOnce();
    await inbox.close();
  });
});

describe('SMTP adapter restricted to test scope', () => {
  it('uses explicit recipients and thread headers with a visible test notice', async () => {
    const config = { ...mailConfig(), sendEnabled: true };
    const message = outgoing();
    const payload = testMailPayload(config, message);
    expect(payload).toMatchObject({
      from: { name: 'JARVIS · Palomares del Campo', address: 'worker@example.test' },
      to: 'editor@example.test',
      bcc: 'worker@example.test',
      envelope: { from: 'worker@example.test', to: ['editor@example.test', 'worker@example.test'] },
      messageId: message.messageId,
      inReplyTo: message.inReplyTo,
      headers: { 'Auto-Submitted': 'auto-replied' },
    });
    expect(payload.text).toContain('Prueba de correo');
    expect(payload.text).toContain('JARVIS');
    expect('cc' in payload).toBe(false);
    expect('replyTo' in payload).toBe(false);
    expect(smtpOptions(config)).toMatchObject({
      requireTLS: true,
      tls: { rejectUnauthorized: true },
      logger: false,
      debug: false,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    await createTestSender(config)(message);
    expect(mocks.sendMail).toHaveBeenCalledWith(payload);
    expect(mocks.smtpClose).toHaveBeenCalledOnce();
  });

  it('does not contact SMTP for a disabled sender, wrong recipient, injected header or invalid Message-ID domain', async () => {
    const config = { ...mailConfig(), sendEnabled: true };
    const message = outgoing();
    await expect(createTestSender({ ...config, sendEnabled: false })(message)).rejects.toThrow(
      'scope',
    );
    for (const invalid of [
      { ...message, to: 'intruder@example.test' },
      { ...message, subject: 'Subject\nBcc: other@example.test' },
      { ...message, messageId: '<id@email-editor.invalid>' },
    ]) {
      await expect(createTestSender(config)(invalid)).rejects.toThrow('scope');
    }
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it('requires explicit acceptance and closes the transport on uncertain or rejected responses', async () => {
    const config = { ...mailConfig(), sendEnabled: true };
    for (const result of [
      { accepted: [], rejected: ['editor@example.test'] },
      { accepted: ['editor@example.test'], rejected: ['worker@example.test'] },
      { accepted: ['other@example.test'], rejected: [] },
      {},
      null,
    ]) {
      mocks.sendMail.mockResolvedValueOnce(result);
      await expect(createTestSender(config)(outgoing())).rejects.toThrow();
    }
    mocks.sendMail.mockRejectedValueOnce(new Error('SMTP failed'));
    await expect(createTestSender(config)(outgoing())).rejects.toThrow('SMTP failed');
    expect(mocks.smtpClose).toHaveBeenCalledTimes(6);
    const admin = { ...outgoing(), audience: 'admin' as const, to: config.policy.adminAddress };
    expect(testMailPayload(config, admin).to).toBe(config.policy.adminAddress);
    expect(testMailPayload(config, admin).bcc).toBe(config.policy.ownAddress);
    const sameRecipient = { ...admin, to: config.policy.ownAddress };
    expect(
      testMailPayload(
        { ...config, policy: { ...config.policy, adminAddress: config.policy.ownAddress } },
        sameRecipient,
      ).envelope.to,
    ).toEqual([config.policy.ownAddress]);
  });
});
