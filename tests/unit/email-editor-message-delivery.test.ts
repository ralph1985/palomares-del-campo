import MailComposer from 'nodemailer/lib/mail-composer';
import PostalMime from 'postal-mime';
import { describe, expect, it } from 'vitest';
import { testMailPayload } from '../../scripts/email-editor/smtp.ts';
import { parseApproval } from '../../scripts/email-editor/inbox.ts';
import {
  previewMessage,
  publishedMessage,
  renderJarvisMessage,
} from '../../scripts/email-editor/messages.ts';
import { mailConfig } from '../fixtures/email-editor-mail.ts';
import { received, testContext } from '../fixtures/email-editor.ts';

describe('JARVIS message delivery', () => {
  it('permits worker recipients from the allowlist, binds admin mail and preserves the blind copy', () => {
    const message = received(testContext()).outbox[0];
    if (!message) throw new Error('Missing fixture');
    const config = { ...mailConfig(), mode: 'worker' as const, sendEnabled: true };
    const outgoing = { ...message, messageId: '<message@example.test>', to: 'other@example.test' };
    expect(testMailPayload(config, outgoing).envelope.to).toEqual([
      'other@example.test',
      'worker@example.test',
    ]);
    expect(testMailPayload(config, outgoing).text).not.toContain('Prueba de correo');
    expect(() => testMailPayload({ ...config, mode: 'prepare' }, outgoing)).toThrow('scope');
    expect(() => testMailPayload(config, { ...outgoing, to: 'stranger@example.test' })).toThrow(
      'scope',
    );
    expect(() => testMailPayload(config, { ...outgoing, audience: 'admin' })).toThrow('scope');
    config.policy.allowedSenders = ['editor@example.test'];
    expect(() => testMailPayload(config, outgoing)).toThrow('scope');
  });
  it('builds a real MIME message with a blind mailbox copy and JARVIS identity, without sending', async () => {
    const config = { ...mailConfig(), sendEnabled: true };
    const outgoing = received(testContext()).outbox[0];
    if (!outgoing) throw new Error('Missing fixture message.');
    const payload = testMailPayload(config, { ...outgoing, messageId: '<message@example.test>' });
    // StreamTransport intentionally keeps Bcc for debugging; SMTP uses the composer default.
    const compiled = new MailComposer(payload).compile();
    const mail = await PostalMime.parse(await compiled.build());
    expect(mail.from?.name).toBe('JARVIS · Palomares del Campo');
    expect(mail.to?.map((address) => address.address)).toEqual(['editor@example.test']);
    expect(mail.headers.some((header) => header.key === 'bcc')).toBe(false);
    expect(compiled.getEnvelope().to).toEqual(['editor@example.test', 'worker@example.test']);
    expect(mail.text).toContain('Soy JARVIS');
    expect(mail.text).toContain('Asistente de la web de Palomares del Campo');
    expect(mail.text).toContain('no modifica ni publica');
  });

  it('keeps the approval command on its own line and uses a concrete review link', () => {
    const code = 'a'.repeat(32);
    const message = previewMessage('Teléfono actualizado.', 'https://preview.example.test/', code);
    const commands = message
      .split('\n')
      .map(parseApproval)
      .filter((value) => value !== null);
    expect(commands).toEqual([code]);
    expect(message).toContain('https://preview.example.test/');
    expect(
      renderJarvisMessage(message).match(/Asistente de la web de Palomares del Campo/g),
    ).toHaveLength(1);
  });

  it('describes preparation accurately and keeps the blind copy on queued clarifications', () => {
    const outgoing = received(testContext()).outbox[0];
    if (!outgoing) throw new Error('Missing fixture.');
    const payload = testMailPayload(
      { ...mailConfig(), mode: 'prepare', sendEnabled: true },
      { ...outgoing, messageId: '<message@example.test>' },
    );
    expect(payload.text).toContain('He recibido tu solicitud');
    expect(payload.text).not.toContain('Prueba de correo');
    expect(payload.bcc).toBe('worker@example.test');
  });
  it('does not contradict the verified publication notification in prepare mode', () => {
    const text = renderJarvisMessage(publishedMessage('https://example.test/'), 'prepare');
    expect(text).toContain('El cambio ya está publicado');
    expect(text).not.toContain('aún no están publicados');
    expect(text).not.toContain('Prueba de correo');
  });
  it('explains that a shared Preview link is private and can expire', () => {
    expect(
      previewMessage(
        'Borrador.',
        'https://palomares-test.vercel.app/?_vercel_share=fixture',
        'a'.repeat(32),
      ),
    ).toContain('privado y temporal');
  });
  it('never sends a pending notice superseded by a reconciled Preview', () => {
    const message = received(testContext()).outbox[0];
    if (!message) throw new Error('Missing fixture.');
    expect(() =>
      testMailPayload(
        { ...mailConfig(), sendEnabled: true },
        { ...message, status: 'cancelled', messageId: '<message@example.test>' },
      ),
    ).toThrow('scope');
  });
});
