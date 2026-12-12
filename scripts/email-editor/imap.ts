import { ImapFlow } from 'imapflow';
import type { MailTestConfiguration } from './config.ts';
import { maximumMailBytes, type TestInbox } from './mail-types.ts';
import * as v from './validation.ts';

export function imapOptions(configuration: MailTestConfiguration) {
  return {
    host: configuration.imap.host,
    port: configuration.imap.port,
    secure: true,
    auth: { user: configuration.imap.user, pass: configuration.imap.password },
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' as const },
    logger: false as const,
    disableAutoIdle: true,
    disableCompression: true,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    maxLiteralSize: maximumMailBytes,
    maxLineLength: 65_536,
  };
}

export function createTestInbox(config: MailTestConfiguration): TestInbox {
  const client = new ImapFlow(imapOptions(config));
  // ImapFlow errors may contain account/server details. They are never logged here.
  client.on('error', () => undefined);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  return {
    async open() {
      deadline = setTimeout(() => client.close(), 90_000);
      deadline.unref();
      await client.connect();
      const mailbox = await client.mailboxOpen(config.imap.mailbox, { readOnly: true });
      return {
        uidValidity: v.integer(Number(mailbox.uidValidity), 1),
        uidNext: v.integer(mailbox.uidNext, 1),
        readOnly: mailbox.readOnly === true,
      };
    },
    async headers(lowerUid, upperUid) {
      const messages = await client.fetchAll(
        `${lowerUid}:${upperUid}`,
        { headers: true, size: true },
        { uid: true },
      );
      return messages.map((message) => {
        if (!message.headers) throw new Error('IMAP did not return headers.');
        return {
          uid: v.integer(message.uid, 1),
          size: v.integer(message.size),
          headers: message.headers,
        };
      });
    },
    async source(uid) {
      const message = await client.fetchOne(
        String(uid),
        { source: { start: 0, maxLength: maximumMailBytes + 1 } },
        { uid: true },
      );
      if (!message) return null;
      if (!message.source) throw new Error('IMAP did not return source.');
      return message.source;
    },
    async close() {
      clearTimeout(deadline);
      client.close();
    },
  };
}
