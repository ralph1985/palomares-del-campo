import nodemailer from 'nodemailer';
import type { MailTestConfiguration } from './config.ts';
import type { OutgoingMessage } from './types.ts';
import * as v from './validation.ts';
import { jarvisIdentity, renderJarvisMessage } from './messages.ts';
import { requestReference } from './thread-binding.ts';

export function smtpOptions(config: MailTestConfiguration) {
  return {
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: { user: config.smtp.user, pass: config.smtp.password },
    requireTLS: true,
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' as const },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

export function testMailPayload(config: MailTestConfiguration, message: OutgoingMessage) {
  v.messageId(message.messageId);
  v.messageId(message.inReplyTo);
  v.list(message.references, v.messageId);
  v.nonempty(message.text);
  const domain = config.policy.ownAddress.split('@')[1];
  const recipientAllowed =
    message.audience === 'admin'
      ? message.to === config.policy.adminAddress
      : config.mode === 'worker'
        ? config.policy.allowedSenders.includes(message.to)
        : message.to === config.testSender;
  if (
    !config.sendEnabled ||
    message.status === 'cancelled' ||
    !recipientAllowed ||
    !message.messageId.endsWith(`@${domain}>`) ||
    /[\r\n]/.test(message.subject)
  ) {
    throw new Error('Outgoing mail is outside the configured test scope.');
  }
  const recipients = [...new Set([message.to, config.policy.ownAddress])];
  return {
    from: { name: jarvisIdentity.name, address: config.policy.ownAddress },
    to: message.to,
    bcc: config.policy.ownAddress,
    envelope: { from: config.policy.ownAddress, to: recipients },
    subject: /^re:\s*/i.test(message.subject) ? message.subject : `Re: ${message.subject}`,
    text: renderJarvisMessage(
      `${message.text}\n\n${requestReference(v.identifier(message.requestId))}`,
      config.mode,
    ),
    messageId: message.messageId,
    inReplyTo: message.inReplyTo,
    references: message.references,
    headers: { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' },
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

export function createTestSender(
  config: MailTestConfiguration,
): (message: OutgoingMessage) => Promise<void> {
  return async (message) => {
    const payload = testMailPayload(config, message);
    const transport = nodemailer.createTransport(smtpOptions(config));
    try {
      const result: unknown = await transport.sendMail(payload);
      const record = v.record(result);
      const accepted = v.list(record.accepted, v.address);
      const rejected = v.list(record.rejected, v.address);
      const expected = new Set(payload.envelope.to);
      if (
        new Set(accepted).size !== expected.size ||
        accepted.some((recipient) => !expected.has(recipient)) ||
        rejected.length
      ) {
        throw new Error('SMTP acceptance could not be confirmed.');
      }
    } finally {
      transport.close();
    }
  };
}
