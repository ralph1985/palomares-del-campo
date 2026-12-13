import { readMailTestConfiguration } from '../../scripts/email-editor/config.ts';

export const testMailEnvironment: NodeJS.ProcessEnv = {
  WEB_EDIT_REUSE_BANDOS_MAILBOX: 'false',
  WEB_EDIT_MODE: 'mail-test',
  WEB_EDIT_AUTH_MODE: 'trusted-headers',
  WEB_EDIT_IMAP_HOST: 'imap.example.test',
  WEB_EDIT_IMAP_PORT: '993',
  WEB_EDIT_IMAP_USER: 'worker@example.test',
  WEB_EDIT_IMAP_PASSWORD: 'fixture-password',
  WEB_EDIT_SMTP_HOST: 'smtp.example.test',
  WEB_EDIT_SMTP_USER: 'worker@example.test',
  WEB_EDIT_SMTP_PASSWORD: 'fixture-password',
  WEB_EDIT_FROM: 'worker@example.test',
  WEB_EDIT_ALLOWED_SENDERS: 'editor@example.test,other@example.test',
  WEB_EDIT_ADMIN_TO: 'admin@example.test',
  WEB_EDIT_TEST_SENDER: 'editor@example.test',
  WEB_EDIT_STATE_DIR: '/tmp/email-editor-mail-fixture',
  WEB_EDIT_TRUSTED_AUTHSERV_ID: 'mx.example.test',
  WEB_EDIT_AUTH_HEADERS_VERIFIED: 'true',
  WEB_EDIT_SEND_ENABLED: 'false',
};

export const mailConfig = () => readMailTestConfiguration(testMailEnvironment);

export function rawMail(
  options: {
    uid?: number;
    from?: string;
    subject?: string;
    body?: string;
    contentType?: string;
    auth?: string;
    extraHeaders?: string[];
    inReplyTo?: string;
    references?: string;
  } = {},
): Buffer {
  const uid = options.uid ?? 1;
  return Buffer.from(
    [
      `From: ${options.from ?? 'Editor <editor@example.test>'}`,
      'To: worker@example.test',
      `Subject: ${options.subject ?? '[WEB PALOMARES] Cambiar el telefono de prueba'}`,
      `Message-ID: <mail-${uid}@example.test>`,
      `Authentication-Results: ${options.auth ?? 'mx.example.test; dkim=pass header.d=example.test; dmarc=pass header.from=example.test'}`,
      'MIME-Version: 1.0',
      `Content-Type: ${options.contentType ?? 'text/plain; charset=utf-8'}`,
      ...(options.inReplyTo ? [`In-Reply-To: ${options.inReplyTo}`] : []),
      ...(options.references ? [`References: ${options.references}`] : []),
      ...(options.extraHeaders ?? []),
      '',
      options.body ?? 'Quiero cambiar el telefono de la ficha.',
    ].join('\r\n'),
  );
}

export const rawHeaders = (source: Buffer): Buffer =>
  source.subarray(0, source.indexOf('\r\n\r\n') + 4);
