import { createHash } from 'node:crypto';
import type { EditorState } from './types.ts';

export const requestReference = (id: string) => `Referencia JARVIS: ${id}`;

/** Only full DKIM-signed body data may bind an unsigned reply to an existing request. */
export function signedBodyRequest(
  text: string | undefined,
  newText: string | null,
  sender: string,
  state: EditorState,
): string | null {
  const approval = newText === null ? null : /^APROBAR ([a-f0-9]{32})$/.exec(newText.trim())?.[1];
  const codeHash = approval ? createHash('sha256').update(approval).digest('hex') : null;
  // An approval binds by its unique reviewed code, never by copied conversation or references.
  const references = codeHash
    ? []
    : [
        ...new Set(
          [...(text ?? '').matchAll(/^Referencia JARVIS: ([a-zA-Z0-9-]{1,80})\s*$/gm)].map(
            (match) => match[1],
          ),
        ),
      ];
  const matches = state.requests.filter(
    (request) =>
      request.participant === sender &&
      (codeHash
        ? request.status === 'awaiting_approval' &&
          request.review?.codeHash === codeHash &&
          !request.review.consumed
        : references.includes(request.id)),
  );
  if (matches.length > 1 || references.length > 1)
    throw new Error('Ambiguous signed body references.');
  return matches[0]?.id ?? null;
}
