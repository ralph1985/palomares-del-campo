import { update } from './core.ts';
import type { EditorState } from './types.ts';

/** Persist this transition BEFORE contacting SMTP. Never automatically retry in_flight. */
export function beginDelivery(state: EditorState, id: string): EditorState {
  return changeDelivery(state, id, ['pending'], 'in_flight');
}

export function confirmDelivery(state: EditorState, id: string): EditorState {
  return changeDelivery(state, id, ['in_flight', 'uncertain'], 'sent');
}

/** A transport adapter may call this only after proving the message was not accepted. */
export function retryDeliveryAfterReconciliation(state: EditorState, id: string): EditorState {
  return changeDelivery(state, id, ['uncertain'], 'pending');
}

function changeDelivery(
  state: EditorState,
  id: string,
  allowed: readonly string[],
  status: 'pending' | 'in_flight' | 'sent',
): EditorState {
  return update(state, (draft) => {
    const message = draft.outbox.find((item) => item.id === id);
    if (!message || !allowed.includes(message.status))
      throw new Error('Invalid outgoing delivery transition.');
    message.status = status;
  });
}

export function recoverInterruptedDeliveries(state: EditorState): EditorState {
  if (!state.outbox.some((message) => message.status === 'in_flight')) return state;
  return update(state, (draft) => {
    for (const message of draft.outbox) {
      if (message.status === 'in_flight') message.status = 'uncertain';
    }
  });
}
