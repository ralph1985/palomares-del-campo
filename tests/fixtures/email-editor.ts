import type {
  EditorState,
  IncomingMessage,
  WorkflowContext,
} from '../../scripts/email-editor/types.ts';
import { emptyState } from '../../scripts/email-editor/types.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import {
  simulatedMessage,
  simulationPolicy,
  simulationPreview,
} from '../../scripts/email-editor/simulation.ts';
import {
  markChecking,
  offerPreview,
  queueRequest,
  startEditing,
} from '../../scripts/email-editor/workflow.ts';

export function testContext(): WorkflowContext {
  let ids = 0;
  let codes = 0;
  return {
    now: () => '2026-12-12T12:00:00.000Z',
    id: () => `fixture-${++ids}`,
    code: () => (++codes).toString(16).padStart(32, '0'),
  };
}

export function requestId(state: EditorState): string {
  const id = state.requests[0]?.id;
  if (!id) throw new Error('Missing fixture request.');
  return id;
}

export function latestCode(state: EditorState): string {
  const code = state.outbox.at(-1)?.text.match(/APROBAR ([a-f0-9]{32})/)?.[1];
  if (!code) throw new Error('Missing fixture approval code.');
  return code;
}

export function reply(
  state: EditorState,
  uid: number,
  text: string,
  overrides: Partial<IncomingMessage> = {},
): IncomingMessage {
  const parent = state.outbox.at(-1)?.messageId;
  if (!parent) throw new Error('Missing fixture thread.');
  return simulatedMessage(uid, {
    inReplyTo: parent,
    subject: 'Re: petición',
    text,
    newText: text,
    ...overrides,
  });
}

export function received(context: WorkflowContext): EditorState {
  return receiveMessage(emptyState(), simulatedMessage(1), simulationPolicy, context);
}

export function previewReady(context: WorkflowContext): EditorState {
  let state = received(context);
  const id = requestId(state);
  state = queueRequest(state, id, context);
  state = startEditing(state, id, context);
  state = markChecking(state, id, '<simulation-1@example.test>', context);
  return offerPreview(
    state,
    id,
    '<simulation-1@example.test>',
    simulationPreview,
    'Teléfono actualizado.',
    context,
  );
}
