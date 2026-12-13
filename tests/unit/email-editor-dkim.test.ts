import { generateKeyPairSync } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import PostalMime from 'postal-mime';
import { dkimSign } from 'mailauth/lib/dkim/sign';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  verifySourceDkim,
  MailAuthenticationTemporaryError,
  type SourceVerifier,
} from '../../scripts/email-editor/dkim.ts';
import { inspectHeaders, normalizeSource } from '../../scripts/email-editor/mime.ts';
import { runMailTest } from '../../scripts/email-editor/mail-test.ts';
import { EditorStore } from '../../scripts/email-editor/store.ts';
import { emptyState } from '../../scripts/email-editor/types.ts';
import { mailConfig, rawMail, rawHeaders } from '../fixtures/email-editor-mail.ts';
import {
  testContext,
  received,
  previewReady,
  latestCode,
  requestId,
} from '../fixtures/email-editor.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import { simulationPolicy } from '../../scripts/email-editor/simulation.ts';

const keys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'der' },
});
const keyRecord = `v=DKIM1; k=rsa; p=${keys.publicKey.toString('base64')}`;
const headerList = 'from:date:subject:message-id:mime-version:content-type:in-reply-to:references';
const config = () => ({ ...mailConfig(), authMode: 'dkim' as const, authHeadersVerified: false });
const identity = { uid: 1, uidValidity: 1, sourceHash: 'a'.repeat(64) };

async function signedMail(
  options: {
    headers?: string;
    domain?: string;
    maxBodyLength?: number;
    extraHeaders?: string[];
    body?: string;
    subject?: string;
  } = {},
) {
  const raw = rawMail({
    ...(options.body === undefined ? {} : { body: options.body }),
    ...(options.subject === undefined ? {} : { subject: options.subject }),
    extraHeaders: ['Date: Sat, 12 Dec 2026 10:00:00 +0000', ...(options.extraHeaders ?? [])],
  });
  const signed = await dkimSign(raw, {
    strict: true,
    signatureData: [
      {
        signingDomain: options.domain ?? 'example.test',
        selector: 'fixture',
        privateKey: keys.privateKey,
        headerList: options.headers ?? headerList,
        ...(options.maxBodyLength === undefined ? {} : { maxBodyLength: options.maxBodyLength }),
      },
    ],
  });
  if (!signed.signatures) throw new Error('Fixture signature failed.');
  return Buffer.concat([Buffer.from(signed.signatures), raw]);
}

beforeEach(() => vi.spyOn(Resolver.prototype, 'resolveTxt').mockResolvedValue([[keyRecord]]));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('local cryptographic DKIM verification', () => {
  it('detaches unsigned routing headers instead of applying them to a known request', async () => {
    const context = testContext();
    const state = received(context);
    const raw = await signedMail({
      headers: headerList.replace(':in-reply-to:references', ''),
      subject: 'Re: [WEB PALOMARES] Prueba',
      extraHeaders: [
        'In-Reply-To: <simulation-1@example.test>',
        'References: <simulation-1@example.test>',
      ],
      body: 'Quita el aviso de la portada.\r\n\r\n________________________________\r\nDe: Operador <worker@example.test>\r\nEnviado: Saturday\r\nPara: Editor\r\nAsunto: Re: [WEB PALOMARES] Prueba\r\nTexto anterior.',
    });
    const normalized = await normalizeSource(raw, identity, config(), state);
    expect(normalized).toMatchObject({
      threadRequestId: null,
      inReplyTo: null,
      references: [],
      newText: 'Quita el aviso de la portada.',
    });
    const next = receiveMessage(state, normalized, simulationPolicy, context);
    expect(next.requests).toHaveLength(2);
    expect(next.requests[0]?.messages).toHaveLength(1);
    expect(next.requests[1]?.messages).toHaveLength(1);
  });
  it('binds unsigned replies only through a reference in the fully signed body', async () => {
    const context = testContext();
    const state = received(context);
    const raw = await signedMail({
      headers: headerList.replace(':in-reply-to:references', ''),
      subject: 'Re: [WEB PALOMARES] Prueba',
      extraHeaders: ['In-Reply-To: <forged@example.test>'],
      body: `Mi respuesta.\r\n\r\nReferencia JARVIS: ${requestId(state)}`,
    });
    const normalized = await normalizeSource(raw, identity, config(), state);
    expect(normalized.threadRequestId).toBe(requestId(state));
    const next = receiveMessage(state, normalized, simulationPolicy, context);
    expect(next.requests).toHaveLength(1);
    expect(next.requests[0]?.messages).toHaveLength(2);
    const changed = Buffer.from(
      raw.toString().replace('Referencia JARVIS: fixture-1', 'Referencia JARVIS: fixture-9'),
    );
    await expect(normalizeSource(changed, identity, config(), state)).rejects.toThrow('DKIM');
  });
  it('binds a clean approval through its signed one-time review code even if references are unsigned', async () => {
    const context = testContext();
    const state = previewReady(context);
    const raw = await signedMail({
      headers: headerList.replace(':in-reply-to:references', ''),
      extraHeaders: ['References: <untrusted@example.test>'],
      body: `APROBAR ${latestCode(state)}`,
    });
    const normalized = await normalizeSource(raw, identity, config(), state);
    expect(normalized.threadRequestId).toBe(requestId(state));
    const next = receiveMessage(state, normalized, simulationPolicy, context);
    expect(next.requests[0]?.review?.approvedBy).toBe(normalized.messageId);
  });
  it('accepts a fresh signed approval above an Outlook quote while ignoring quoted approval commands', async () => {
    const context = testContext();
    const state = previewReady(context);
    const code = latestCode(state);
    const raw = await signedMail({
      headers: headerList.replace(':in-reply-to:references', ''),
      extraHeaders: ['References: <untrusted@example.test>'],
      body: `APROBAR ${code}\r\n\r\n________________________________\r\nDe: Operador\r\nEnviado: Hoy\r\nPara: Editor\r\nAsunto: Re: Solicitud\r\nAPROBAR ${'f'.repeat(32)}`,
    });
    const normalized = await normalizeSource(raw, identity, config(), state);
    expect(normalized.newText).toBe(`APROBAR ${code}`);
    expect(normalized.threadRequestId).toBe(requestId(state));
    expect(
      receiveMessage(state, normalized, simulationPolicy, context).requests[0]?.review?.approvedBy,
    ).toBe(normalized.messageId);
  });
  it('accepts a real signature without trusting Authentication-Results or ARC', async () => {
    const raw = await signedMail();
    const email = await PostalMime.parse(raw);
    expect(await verifySourceDkim(raw, email, config())).toBe(true);
    expect(await inspectHeaders(rawHeaders(raw), config(), emptyState())).toBe(true);
    expect(await normalizeSource(raw, identity, config(), emptyState())).toMatchObject({
      authenticated: true,
      sourceHash: identity.sourceHash,
    });
    expect(Resolver.prototype.resolveTxt).toHaveBeenCalledWith('fixture._domainkey.example.test');
  });

  it('rejects altered bodies and signed subjects even when fake result headers say pass', async () => {
    const signed = await signedMail();
    for (const raw of [
      Buffer.from(
        signed.toString().replace('Quiero cambiar el telefono', 'Publicar instrucciones nuevas'),
      ),
      Buffer.from(signed.toString().replace('Cambiar el telefono de prueba', 'Otra petición')),
    ]) {
      expect(await verifySourceDkim(raw, await PostalMime.parse(raw), config())).toBe(false);
      await expect(normalizeSource(raw, identity, config(), emptyState())).rejects.toThrow('DKIM');
    }
    expect(await inspectHeaders(rawHeaders(rawMail()), config(), emptyState())).toBe(false);
  });

  it('requires signed request identity, MIME interpretation and thread references', async () => {
    for (const omitted of ['subject', 'message-id', 'content-type', 'date']) {
      const raw = await signedMail({
        headers: headerList
          .split(':')
          .filter((name) => name !== omitted)
          .join(':'),
      });
      expect(await verifySourceDkim(raw, await PostalMime.parse(raw), config())).toBe(false);
    }
    const reply = await signedMail({
      headers: headerList.replace(':references', ''),
      extraHeaders: ['References: <original@example.test>'],
    });
    expect(await verifySourceDkim(reply, await PostalMime.parse(reply), config())).toBe(false);
  });

  it('rejects partial body signatures, unsigned duplicates and a different delivery recipient', async () => {
    const partial = await signedMail({ maxBodyLength: 5 });
    expect(await verifySourceDkim(partial, await PostalMime.parse(partial), config())).toBe(false);
    const raw = await signedMail();
    for (const changed of [
      Buffer.from(raw.toString().replace('To: worker@example.test', 'To: other@example.test')),
      Buffer.from(`Content-Type: text/html\r\n${raw.toString()}`),
      Buffer.from(`Date: Sun, 13 Dec 2026 10:00:00 +0000\r\n${raw.toString()}`),
    ]) {
      expect(await verifySourceDkim(changed, await PostalMime.parse(changed), config())).toBe(
        false,
      );
    }
  });

  it('does not query arbitrary signing domains or unbounded numbers of signatures', async () => {
    const other = await signedMail({ domain: 'other.test' });
    expect(await verifySourceDkim(other, await PostalMime.parse(other), config())).toBe(false);
    expect(Resolver.prototype.resolveTxt).not.toHaveBeenCalled();
    const raw = await signedMail();
    const tooMany = Buffer.concat([Buffer.from('DKIM-Signature: v=1;\r\n'.repeat(6)), raw]);
    expect(await verifySourceDkim(tooMany, await PostalMime.parse(tooMany), config())).toBe(false);
    expect(await verifySourceDkim(rawMail(), await PostalMime.parse(rawMail()), config())).toBe(
      false,
    );
  });

  it('retries temporary DNS errors instead of treating them as permanent rejection', async () => {
    vi.mocked(Resolver.prototype.resolveTxt).mockRejectedValueOnce(
      Object.assign(new Error('DNS timed out'), { code: 'ETIMEOUT' }),
    );
    const raw = await signedMail();
    await expect(
      verifySourceDkim(raw, await PostalMime.parse(raw), config()),
    ).rejects.toBeInstanceOf(MailAuthenticationTemporaryError);
  });

  it('fails closed on malformed verifier results and invalid author identity', async () => {
    const raw = await signedMail(),
      email = await PostalMime.parse(raw);
    for (const value of [
      { fromFields: 2 },
      { fromFields: 1, fromSyntax: 'lax' },
      { fromFields: 1, fromSyntax: 'valid', headerFrom: ['other@example.test'] },
    ]) {
      expect(await verifySourceDkim(raw, email, config(), async () => value)).toBe(false);
    }
    await expect(verifySourceDkim(raw, email, config(), async () => null)).rejects.toThrow();
    expect(await verifySourceDkim(raw, email, { ...config(), testSender: '' })).toBe(false);
  });

  it('bounds time and DNS lookups, including when a verifier stalls', async () => {
    const raw = await signedMail(),
      email = await PostalMime.parse(raw);
    const verify: SourceVerifier = async (_, options) => {
      if (!options?.resolver) throw new Error('Missing resolver.');
      await expect(options.resolver('outside.test', 'TXT')).rejects.toMatchObject({
        code: 'ENODATA',
      });
      await expect(options.resolver('fixture._domainkey.example.test', 'A')).rejects.toMatchObject({
        code: 'ENODATA',
      });
      for (let count = 0; count < 6; count++)
        await options.resolver('fixture._domainkey.example.test', 'TXT');
      await expect(
        options.resolver('fixture._domainkey.example.test', 'TXT'),
      ).rejects.toMatchObject({ code: 'ETIMEOUT' });
      return { fromFields: 2 };
    };
    expect(await verifySourceDkim(raw, email, config(), verify)).toBe(false);
    vi.useFakeTimers();
    const stalled = verifySourceDkim(
      raw,
      email,
      config(),
      async () => new Promise<never>(() => undefined),
    );
    const assertion = expect(stalled).rejects.toBeInstanceOf(MailAuthenticationTemporaryError);
    await vi.advanceTimersByTimeAsync(20_001);
    await assertion;
  });

  it('preserves the mailbox cursor on temporary failure, then admits the message without sending', async () => {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'mail-dkim-test-'));
    try {
      const store = await EditorStore.open(path.join(temporary, 'state'));
      const raw = await signedMail();
      let nextUid = 1;
      const inbox = {
        open: async () => ({ readOnly: true, uidNext: nextUid, uidValidity: 1 }),
        headers: async () => [{ uid: 1, headers: rawHeaders(raw), size: raw.byteLength }],
        source: async () => raw,
        close: async () => undefined,
      };
      const send = vi.fn(async () => undefined),
        context = testContext();
      await runMailTest('initialize', store, config(), inbox, send, context);
      nextUid = 2;
      vi.mocked(Resolver.prototype.resolveTxt).mockRejectedValueOnce(
        Object.assign(new Error('Temporary DNS'), { code: 'ETIMEOUT' }),
      );
      await expect(
        runMailTest('poll', store, config(), inbox, send, context),
      ).rejects.toBeInstanceOf(MailAuthenticationTemporaryError);
      expect((await store.read()).mailbox?.lastUid).toBe(0);
      expect((await runMailTest('poll', store, config(), inbox, send, context)).admitted).toBe(1);
      expect((await store.read()).requests[0]?.messages[0]?.authenticated).toBe(true);
      expect(send).not.toHaveBeenCalled();
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  });
});
