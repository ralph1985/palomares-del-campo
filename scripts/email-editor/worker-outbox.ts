import { hash, update } from './core.ts';
import { blockedMessage } from './messages.ts';
import type { EditorPolicy, EditorState, OutgoingMessage } from './types.ts';

/** Only pending messages may be cancelled; an uncertain SMTP result always requires reconciliation. */
export function cancelObsoleteWorkerMessages(
  state: EditorState,
  policy: EditorPolicy,
): EditorState {
  const obsolete = (message: OutgoingMessage) => {
    if (message.status !== 'pending' || message.audience === 'admin') return false;
    const request = state.requests.find((r) => r.id === message.requestId);
    if (!request || !policy.allowedSenders.includes(message.to)) return true;
    if (message.text.startsWith('Tu cambio está listo para revisar.')) {
      const code = message.text.match(/\nAPROBAR ([a-f0-9]{32})\n/)?.[1];
      return (
        request.status !== 'awaiting_approval' ||
        !request.review ||
        !!request.review.approvedBy ||
        !code ||
        hash(code) !== request.review.codeHash ||
        !message.text.includes(request.review.previewUrl)
      );
    }
    if (message.text.startsWith('El cambio ya está publicado'))
      return (
        request.status !== 'published' ||
        !request.publication ||
        !message.text.includes(request.publication.url)
      );
    if (message.text === blockedMessage && request.status !== 'blocked') return true;
    return message.inReplyTo !== request.messages.at(-1)?.messageId;
  };
  if (!state.outbox.some(obsolete)) return state;
  return update(state, (draft) => {
    for (const message of draft.outbox) if (obsolete(message)) message.status = 'cancelled';
  });
}
