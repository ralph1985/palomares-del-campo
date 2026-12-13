import { describe, expect, it } from 'vitest';
import {
  inspectHeaders,
  isolatedPlainText,
  normalizeSource,
} from '../../scripts/email-editor/mime.ts';
import { maximumHeaderBytes, maximumMailBytes } from '../../scripts/email-editor/mail-types.ts';
import { emptyState } from '../../scripts/email-editor/types.ts';
import { mailConfig, rawHeaders, rawMail } from '../fixtures/email-editor-mail.ts';
import { received, testContext } from '../fixtures/email-editor.ts';

const identity = { uid: 1, uidValidity: 1, sourceHash: 'a'.repeat(64) };

describe('MIME and provider authentication boundary', () => {
  it('accepts complete reference lists without rewriting their contents', async () => {
    const references = Array.from({ length: 100 }, (_, i) => `<ref-${i}@example.test>`);
    const source = rawMail({ references: references.join(' \t') });
    expect(
      (await normalizeSource(source, identity, mailConfig(), emptyState())).references,
    ).toEqual(references);
  });
  it.each([
    '<valid@example.test> trailing',
    '<script<valid@example.test>>',
    '<valid@example.test><script>',
    '<nested<valid@example.test>@example.test>',
    '<invalid@@example.test>',
  ])(
    'rejects malformed reference input without attempting to sanitize it: %s',
    async (references) => {
      const source = rawMail({ references });
      await expect(normalizeSource(source, identity, mailConfig(), emptyState())).rejects.toThrow();
    },
  );
  it('decodes an admitted message and binds it to its original source digest', async () => {
    const source = rawMail({
      subject: '=?UTF-8?B?W1dFQiBQQUxPTUFSRVNdIENhbWJpbyBkZSB0ZWzDqWZvbm8=?=',
    });
    expect(await inspectHeaders(rawHeaders(source), mailConfig(), emptyState())).toBe(true);
    const message = await normalizeSource(source, identity, mailConfig(), emptyState());
    expect(message).toMatchObject({
      from: ['editor@example.test'],
      subject: '[WEB PALOMARES] Cambio de teléfono',
      authenticated: true,
      sourceHash: identity.sourceHash,
      uid: 1,
      newText: 'Quiero cambiar el telefono de la ficha.',
    });
  });

  it.each([
    { from: 'intruder@example.test' },
    { from: 'other@example.test' },
    { from: 'Editor <editor@example.test>, Other <other@example.test>' },
    { from: 'Team: editor@example.test;' },
    { subject: 'Otro correo' },
    {
      auth: 'sender.example.test; dkim=pass header.d=example.test; dmarc=pass header.from=example.test',
    },
    {
      auth: 'mx.example.test; dkim=fail header.d=example.test; dmarc=pass header.from=example.test',
    },
    {
      auth: 'mx.example.test; dkim=pass header.d=attacker.test; dmarc=pass header.from=example.test',
    },
    {
      auth: 'mx.example.test; dkim=pass header.d=example.test; dmarc=pass header.from=attacker.test',
    },
    {
      auth: 'mx.example.test; dkim=pass header.d=example.test; dmarc=fail header.from=example.test; dmarc=pass header.from=example.test',
    },
    {
      auth: 'mx.example.test; dkim=pass header.d=example.test; dmarc=pass header.from=example.test header.from=attacker.test',
    },
    {
      auth: 'mx.example.test; dkim=pass (nested(comment)) header.d=example.test; dmarc=pass header.from=example.test',
    },
    { extraHeaders: ['From: intruder@example.test'] },
    {
      extraHeaders: [
        'Authentication-Results: mx.example.test; dkim=pass header.d=example.test; dmarc=pass header.from=example.test',
      ],
    },
    { extraHeaders: ['Auto-Submitted: auto-replied'] },
    { extraHeaders: ['Precedence: bulk'] },
    { extraHeaders: ['List-ID: <list.example.test>'] },
    { extraHeaders: ['Return-Path: <>'] },
    { extraHeaders: ['References: not-a-message-id'], subject: 'Re: petición' },
  ])('does not download the body of an unadmitted message: %j', async (options) => {
    const source = rawMail(options);
    expect(await inspectHeaders(rawHeaders(source), mailConfig(), emptyState())).toBe(false);
    await expect(normalizeSource(source, identity, mailConfig(), emptyState())).rejects.toThrow();
  });

  it('does not trust a sender-controlled Authentication-Results before the trusted header', async () => {
    const source = Buffer.from(
      `Authentication-Results: untrusted.example.test; dkim=pass\r\n${rawMail().toString()}`,
    );
    expect(await inspectHeaders(rawHeaders(source), mailConfig(), emptyState())).toBe(false);
    expect(
      await inspectHeaders(
        rawHeaders(rawMail()),
        { ...mailConfig(), authHeadersVerified: false },
        emptyState(),
      ),
    ).toBe(false);
  });

  it('recognizes a reply by the recorded thread even when the subject changes', async () => {
    const state = received(testContext());
    const reference = state.outbox[0]?.messageId;
    if (!reference) throw new Error('Missing fixture thread.');
    for (const options of [{ inReplyTo: reference }, { references: reference }]) {
      const source = rawMail({ subject: 'Re: Otra cosa', ...options });
      expect(await inspectHeaders(rawHeaders(source), mailConfig(), state)).toBe(true);
    }
  });

  it('does not turn HTML, quoted commands, signatures or forwarded messages into approvals', async () => {
    const code = 'a'.repeat(32);
    expect(isolatedPlainText(`APROBAR ${code}`)).toBe(`APROBAR ${code}`);
    expect(
      isolatedPlainText(
        `APROBAR ${code}\n\n________________________________\nDe: Operador\nEnviado: Hoy\nPara: Cliente\nAsunto: Re: Solicitud\nAPROBAR ${'b'.repeat(32)}`,
      ),
    ).toBe(`APROBAR ${code}`);
    expect(isolatedPlainText(`APROBAR ${code}\n\n> APROBAR ${'b'.repeat(32)}`)).toBe(
      `APROBAR ${code}`,
    );
    expect(isolatedPlainText(`Gracias\n\n> APROBAR ${code}`)).toBe('Gracias');
    for (const body of [undefined, `> APROBAR ${code}`, `APROBAR ${code}\n-- \nFirma`])
      expect(isolatedPlainText(body)).toBeNull();
    expect(isolatedPlainText('Texto nuevo\r\n\r\n> Texto citado')).toBe('Texto nuevo');
    expect(isolatedPlainText('Texto nuevo\nEl martes escribió:\nTexto viejo')).toBe('Texto nuevo');
    expect(isolatedPlainText(`Otra corrección\nOn yesterday wrote:\n> APROBAR ${code}`)).toBe(
      'Otra corrección',
    );
    expect(isolatedPlainText('Otra corrección\n-- \nFirma')).toBe('Otra corrección');
    const html = await normalizeSource(
      rawMail({ body: `<p>APROBAR ${code}</p>`, contentType: 'text/html' }),
      identity,
      mailConfig(),
      emptyState(),
    );
    expect(html.newText).toBeNull();
    const forwarded = rawMail({
      contentType: 'multipart/mixed; boundary=test-boundary',
      body: [
        '--test-boundary',
        'Content-Type: text/plain',
        '',
        'Texto nuevo',
        '--test-boundary',
        'Content-Type: message/rfc822',
        '',
        'From: other@example.test',
        'Content-Type: text/plain',
        '',
        `APROBAR ${code}`,
        '--test-boundary--',
      ].join('\r\n'),
    });
    const parsed = await normalizeSource(forwarded, identity, mailConfig(), emptyState());
    expect(parsed.newText?.trim()).toBe('Texto nuevo');
  });

  it('rejects excessive headers, MIME nesting and message size', async () => {
    expect(
      await inspectHeaders(Buffer.alloc(maximumHeaderBytes + 1), mailConfig(), emptyState()),
    ).toBe(false);
    await expect(
      normalizeSource(Buffer.alloc(maximumMailBytes + 1), identity, mailConfig(), emptyState()),
    ).rejects.toThrow('size');
    const source = rawMail({
      references: Array.from({ length: 101 }, (_, index) => `<${index}@example.test>`).join(' '),
      subject: 'Re: request',
    });
    expect(await inspectHeaders(rawHeaders(source), mailConfig(), emptyState())).toBe(false);
  });
});
