import PostalMime, { addressParser, type Email } from 'postal-mime';
import type { IncomingMessage, EditorState } from './types.ts';
import type { MailTestConfiguration } from './config.ts';
import { parseIncomingMessage } from './schema.ts';
import { maximumMailBytes, maximumHeaderBytes } from './mail-types.ts';
import { verifySourceDkimEvidence } from './dkim.ts';
import { signedBodyRequest } from './thread-binding.ts';

const options = {
  forceRfc822Attachments: true,
  maxRfc822NestingDepth: 0,
  maxNestingDepth: 20,
  maxPartCount: 100,
  maxHeadersSize: maximumHeaderBytes,
};

const headers = (email: Email, key: string): string[] =>
  email.headers.filter((header) => header.key === key).map((header) => header.value);

export function authenticatedByProvider(email: Email, sender: string, authservId: string): boolean {
  const results = headers(email, 'authentication-results');
  const first = results[0];
  if (
    !first ||
    results.filter((result) => result.split(';')[0]?.trim() === authservId).length !== 1 ||
    first.split(';')[0]?.trim() !== authservId
  )
    return false;
  // Deliberately limited grammar: unsupported/ambiguous provider output fails closed.
  const clean = first.replace(/\([^()]*\)/g, '');
  if (/[()"\\\r\n]/.test(clean)) return false;
  const domain = sender.split('@')[1]?.toLowerCase();
  const clauses = clean
    .split(';')
    .slice(1)
    .map((item) => item.trim().split(/\s+/));
  return ['dmarc', 'dkim'].every((method) => {
    if (
      method === 'dmarc' &&
      clauses.filter((tokens) => tokens[0]?.startsWith('dmarc=')).length !== 1
    )
      return false;
    const matching = clauses.filter((tokens) => tokens[0] === `${method}=pass`);
    const property = method === 'dmarc' ? 'header.from' : 'header.d';
    return matching.some((tokens) => {
      const values = tokens.filter((token) => token.startsWith(`${property}=`));
      return values.length === 1 && values[0]?.slice(property.length + 1).toLowerCase() === domain;
    });
  });
}

export function isolatedPlainText(text: string | undefined): string | null {
  if (text === undefined) return null;
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  const quote = lines.findIndex(
    (line, index) =>
      /^\s*>|^On .+wrote:\s*$|^El .+escribió:\s*$|^-- $|^-{2,}\s*(Original Message|Mensaje original)/i.test(
        line,
      ) ||
      (/^_{5,}\s*$/.test(line) &&
        /^(?:De|From):\s/.test(lines[index + 1] ?? '') &&
        lines.slice(index + 2, index + 6).some((next) => /^(?:Asunto|Subject):\s/.test(next))),
  );
  const fresh = (quote < 0 ? lines : lines.slice(0, quote)).join('\n').trim();
  // Only the fresh block may approve. A recognized quote may follow; signatures may not.
  if (
    (/APROBAR\b/.test(fresh) || (!fresh && /APROBAR\b/.test(text))) &&
    (!/^APROBAR [a-f0-9]{32}$/.test(fresh) || (quote >= 0 && /^-- $/.test(lines[quote] ?? '')))
  )
    return null;
  return fresh;
}

function messageReferences(value: string | undefined): string[] {
  if (!value) return [];
  const ids = value.match(/<[^<>\s@]+@[^<>\s@]+>/g) ?? [];
  if (value.replace(/<[^<>\s@]+@[^<>\s@]+>/g, '').trim() || ids.length > 100) {
    throw new Error('Unsupported message references.');
  }
  return ids;
}

function isCandidate(email: Email, config: MailTestConfiguration, state: EditorState): boolean {
  if (config.authMode === 'trusted-headers' && !config.authHeadersVerified) return false;
  if (
    ['from', 'subject', 'message-id'].some((key) => headers(email, key).length !== 1) ||
    ['references', 'in-reply-to'].some((key) => headers(email, key).length > 1)
  )
    return false;
  const sender = email.from?.address;
  const rawFrom = headers(email, 'from')[0];
  if (
    !rawFrom ||
    addressParser(rawFrom, { flatten: true }).length !== 1 ||
    !sender ||
    (config.mode !== 'worker' && sender !== config.testSender) ||
    !config.policy.allowedSenders.includes(sender) ||
    (config.authMode === 'trusted-headers'
      ? !authenticatedByProvider(email, sender, config.trustedAuthservId)
      : headers(email, 'dkim-signature').length === 0)
  )
    return false;
  if (
    headers(email, 'auto-submitted').some((value) => value.trim().toLowerCase() !== 'no') ||
    headers(email, 'precedence').some((value) => /^(bulk|list|junk)$/i.test(value.trim())) ||
    headers(email, 'return-path').some((value) => value.trim() === '<>') ||
    headers(email, 'list-id').length
  )
    return false;
  if (email.subject?.replace(/^(?:re:\s*)+/i, '').startsWith('[WEB PALOMARES]')) return true;
  const refs = [email.inReplyTo, ...messageReferences(email.references)];
  return state.requests.some(
    (request) =>
      request.participant === sender &&
      (request.messages.some((message) => refs.includes(message.messageId)) ||
        state.outbox.some(
          (message) => message.requestId === request.id && refs.includes(message.messageId),
        )),
  );
}

export async function inspectHeaders(
  source: Uint8Array,
  config: MailTestConfiguration,
  state: EditorState,
): Promise<boolean> {
  if (source.byteLength > maximumHeaderBytes) return false;
  try {
    return isCandidate(await PostalMime.parse(source, options), config, state);
  } catch {
    return false;
  }
}

export async function normalizeSource(
  source: Uint8Array,
  identity: { uid: number; uidValidity: number; sourceHash: string },
  config: MailTestConfiguration,
  state: EditorState,
): Promise<IncomingMessage> {
  if (source.byteLength > maximumMailBytes)
    throw new Error('Message size exceeds the admitted limit.');
  const email = await PostalMime.parse(source, options);
  if (!isCandidate(email, config, state)) throw new Error('Message is not admitted for this test.');
  const newText = isolatedPlainText(email.text);
  let binding:
    { threadRequestId: string | null; inReplyTo: null; references: string[] } | undefined;
  if (config.authMode === 'dkim') {
    const evidence = await verifySourceDkimEvidence(source, email, config);
    if (!evidence)
      throw new Error(
        'The message does not have a valid aligned DKIM signature covering the request.',
      );
    if (!evidence.threadHeadersSigned) {
      const requestId = signedBodyRequest(email.text, newText, email.from?.address ?? '', state);
      if (
        requestId === null &&
        !email.subject?.replace(/^(?:re:\s*)+/i, '').startsWith('[WEB PALOMARES]')
      )
        throw new Error('No authenticated request topic.');
      binding = { threadRequestId: requestId, inReplyTo: null, references: [] };
    }
  }
  return parseIncomingMessage({
    account: config.account,
    mailbox: config.imap.mailbox,
    ...identity,
    messageId: email.messageId,
    inReplyTo: email.inReplyTo ?? null,
    references: messageReferences(email.references),
    from: [email.from?.address],
    subject: email.subject ?? '',
    text: (email.text ?? '').replaceAll('\r\n', '\n'),
    newText,
    authenticated: true,
    automatic: false,
    ...binding,
  });
}
