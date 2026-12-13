import path from 'node:path';
import { createHash } from 'node:crypto';
import { parsePolicy } from './schema.ts';
import type { EditorPolicy } from './types.ts';

export class MailConfigurationError extends Error {}

export interface MailTestConfiguration {
  mode: 'mail-test' | 'prepare' | 'worker';
  policy: EditorPolicy;
  account: string;
  stateDirectory: string;
  testSender: string;
  trustedAuthservId: string;
  authHeadersVerified: boolean;
  authMode: 'dkim' | 'trusted-headers';
  sendEnabled: boolean;
  imap: { host: string; port: number; user: string; password: string; mailbox: string };
  smtp: { host: string; port: number; secure: boolean; user: string; password: string };
}

export function readMailTestConfiguration(env: NodeJS.ProcessEnv): MailTestConfiguration {
  const required = (key: string): string => {
    const value = env[key];
    if (!value?.trim()) throw new MailConfigurationError(`Falta ${key}.`);
    return value;
  };
  const invalid = (key: string): never => {
    throw new MailConfigurationError(`Revisa ${key}.`);
  };
  const flag = (key: string): boolean => {
    const value = env[key] ?? 'false';
    if (value !== 'true' && value !== 'false') return invalid(key);
    return value === 'true';
  };
  const port = (key: string, fallback: number): number => {
    const value = Number(env[key] ?? fallback);
    if (!Number.isInteger(value) || value < 1 || value > 65535) return invalid(key);
    return value;
  };
  const host = (key: string): string => {
    const value = required(key);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(value)) return invalid(key);
    return value;
  };
  const mode = env.WEB_EDIT_MODE;
  if (mode !== 'mail-test' && mode !== 'prepare' && mode !== 'worker')
    return invalid('WEB_EDIT_MODE (mail-test, prepare o worker)');
  if (flag('WEB_EDIT_REUSE_BANDOS_MAILBOX')) {
    return invalid('WEB_EDIT_REUSE_BANDOS_MAILBOX (el editor requiere un buzón independiente)');
  }
  const imapHost = host('WEB_EDIT_IMAP_HOST');
  const smtpHost = host('WEB_EDIT_SMTP_HOST');
  const mailboxUser = required('WEB_EDIT_IMAP_USER');
  const smtpUser = env.WEB_EDIT_SMTP_USER?.trim() || mailboxUser;
  const allowedSenders = required('WEB_EDIT_ALLOWED_SENDERS')
    .split(',')
    .map((item) => item.trim());
  let policy: EditorPolicy;
  try {
    policy = parsePolicy({
      allowedSenders,
      ownAddress: env.WEB_EDIT_FROM?.trim() || mailboxUser,
      adminAddress: env.WEB_EDIT_ADMIN_TO?.trim() || allowedSenders[0],
    });
  } catch (error) {
    if (error instanceof MailConfigurationError) throw error;
    return invalid('WEB_EDIT_ALLOWED_SENDERS/WEB_EDIT_FROM/WEB_EDIT_ADMIN_TO');
  }
  const testSender = env.WEB_EDIT_TEST_SENDER?.trim() || allowedSenders[0];
  if (!testSender) return invalid('WEB_EDIT_TEST_SENDER');
  if (mode !== 'worker' && !policy.allowedSenders.includes(testSender))
    return invalid('WEB_EDIT_TEST_SENDER');
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(testSender)) return invalid('WEB_EDIT_TEST_SENDER');
  const stateDirectory = required('WEB_EDIT_STATE_DIR');
  if (!path.isAbsolute(stateDirectory)) return invalid('WEB_EDIT_STATE_DIR');
  const authHeadersVerified = flag('WEB_EDIT_AUTH_HEADERS_VERIFIED');
  const authMode = env.WEB_EDIT_AUTH_MODE ?? 'dkim';
  if (authMode !== 'dkim' && authMode !== 'trusted-headers') return invalid('WEB_EDIT_AUTH_MODE');
  const trustedAuthservId = env.WEB_EDIT_TRUSTED_AUTHSERV_ID?.trim()
    ? host('WEB_EDIT_TRUSTED_AUTHSERV_ID')
    : '';
  if (authMode === 'trusted-headers' && authHeadersVerified && !trustedAuthservId)
    required('WEB_EDIT_TRUSTED_AUTHSERV_ID');
  const imap = {
    host: imapHost,
    port: port('WEB_EDIT_IMAP_PORT', 993),
    user: mailboxUser,
    password: required('WEB_EDIT_IMAP_PASSWORD'),
    mailbox: env.WEB_EDIT_IMAP_MAILBOX ?? 'INBOX',
  };
  if (!imap.mailbox.trim() || /[\r\n\0]/.test(imap.mailbox))
    return invalid('WEB_EDIT_IMAP_MAILBOX');
  const smtp = {
    host: smtpHost,
    port: port('WEB_EDIT_SMTP_PORT', 587),
    secure: flag('WEB_EDIT_SMTP_SECURE'),
    user: smtpUser,
    password: env.WEB_EDIT_SMTP_PASSWORD?.trim()
      ? required('WEB_EDIT_SMTP_PASSWORD')
      : smtpUser === mailboxUser
        ? imap.password
        : required('WEB_EDIT_SMTP_PASSWORD'),
  };
  return {
    mode,
    policy,
    testSender,
    stateDirectory,
    trustedAuthservId,
    imap,
    smtp,
    authHeadersVerified,
    authMode,
    sendEnabled: flag('WEB_EDIT_SEND_ENABLED'),
    account: createHash('sha256')
      .update(
        JSON.stringify([
          imap.host,
          imap.port,
          imap.user,
          imap.mailbox,
          policy.ownAddress,
          testSender,
        ]),
      )
      .digest('hex'),
  };
}
