import { Resolver } from 'node:dns/promises';
import { dkimVerify } from 'mailauth/lib/dkim/verify';
import type { Email } from 'postal-mime';
import type { MailTestConfiguration } from './config.ts';
import * as v from './validation.ts';

export class MailAuthenticationTemporaryError extends Error {
  constructor() {
    super('Verificación DKIM temporalmente no disponible; no se avanza el cursor.');
  }
}

export type SourceVerifier = (
  source: Buffer,
  options: Parameters<typeof dkimVerify>[1],
) => Promise<unknown>;

export async function verifySourceDkimEvidence(
  source: Uint8Array,
  email: Email,
  config: MailTestConfiguration,
  verify: SourceVerifier = dkimVerify,
): Promise<{ threadHeadersSigned: boolean } | null> {
  const domain = config.testSender.split('@')[1]?.toLowerCase();
  if (!domain) return null;
  const values = (key: string) => email.headers.filter((header) => header.key === key);
  const signatures = values('dkim-signature');
  if (
    !signatures.length ||
    signatures.length > 5 ||
    values('to').length !== 1 ||
    !email.to?.some((recipient) => recipient.address === config.policy.ownAddress)
  )
    return null;
  const required = ['from', 'date', 'subject', 'message-id'];
  const optional = [
    'mime-version',
    'content-type',
    'content-transfer-encoding',
    'in-reply-to',
    'references',
  ];
  if (
    required.some((key) => values(key).length !== 1) ||
    optional.some((key) => values(key).length > 1)
  )
    return null;
  const signedFields = [...required, ...optional.filter((key) => values(key).length === 1)];
  const dns = new Resolver({ timeout: 3_000, tries: 1 });
  let queries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw: unknown = await Promise.race([
      verify(Buffer.from(source), {
        strict: true,
        rejectRsaSha1: true,
        minBitLength: 2048,
        maxSignatures: 5,
        resolver: async (name, kind) => {
          if (
            kind !== 'TXT' ||
            !/^[-_a-z0-9.]+$/i.test(name) ||
            !name.toLowerCase().endsWith(`._domainkey.${domain}`)
          ) {
            throw Object.assign(new Error('Outside the allowed DKIM domain.'), { code: 'ENODATA' });
          }
          if (++queries > 6)
            throw Object.assign(new Error('DKIM DNS budget exceeded.'), { code: 'ETIMEOUT' });
          return dns.resolveTxt(name);
        },
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new MailAuthenticationTemporaryError()), 20_000);
        timer.unref();
      }),
    ]);
    const result = v.record(raw);
    if (
      result.fromFields !== 1 ||
      result.fromSyntax !== 'valid' ||
      v.list(result.headerFrom, v.address).join(',') !== config.testSender
    )
      return null;
    const results = v.list(result.results, v.record);
    let temporaryFailure = false;
    for (const signature of results) {
      const status = v.record(signature.status);
      if (signature.signingDomain !== domain) continue;
      if (status.result === 'temperror') temporaryFailure = true;
      if (
        status.result !== 'pass' ||
        status.testing === true ||
        signature.signatureTimeValid !== true ||
        signature.canonBodyLengthLimited !== false ||
        !['rsa-sha256', 'ed25519-sha256'].includes(v.string(signature.algo))
      )
        continue;
      const headers = v.record(signature.signingHeaders);
      const keys = v
        .string(headers.keys)
        .split(':')
        .map((key) => key.trim().toLowerCase());
      if (
        signedFields
          .filter((key) => !['in-reply-to', 'references'].includes(key))
          .every((key) => keys.includes(key))
      )
        return { threadHeadersSigned: signedFields.every((key) => keys.includes(key)) };
    }
    if (temporaryFailure) throw new MailAuthenticationTemporaryError();
    return null;
  } finally {
    clearTimeout(timer);
    dns.cancel();
  }
}

/** Strict compatibility entrypoint: both content and thread headers must be signed. */
export async function verifySourceDkim(
  source: Uint8Array,
  email: Email,
  config: MailTestConfiguration,
  verify: SourceVerifier = dkimVerify,
): Promise<boolean> {
  return (
    (await verifySourceDkimEvidence(source, email, config, verify))?.threadHeadersSigned === true
  );
}
