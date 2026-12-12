import { systemContext } from './core.ts';
import { receiveMessage } from './inbox.ts';
import type {
  EditorPolicy,
  EditorState,
  IncomingMessage,
  PublicationObservation,
  WorkflowContext,
} from './types.ts';
import {
  askQuestion,
  authorizePublication,
  markChecking,
  markPublished,
  offerPreview,
  queueRequest,
  startEditing,
} from './workflow.ts';

export const simulationPolicy: EditorPolicy = {
  allowedSenders: ['editor@example.test'],
  ownAddress: 'worker@example.test',
  adminAddress: 'admin@example.test',
};

export function simulatedMessage(
  uid: number,
  overrides: Partial<IncomingMessage> = {},
): IncomingMessage {
  return {
    account: 'simulation',
    mailbox: 'INBOX',
    uidValidity: 1,
    uid,
    messageId: `<simulation-${uid}@example.test>`,
    inReplyTo: null,
    references: [],
    from: ['editor@example.test'],
    subject: '[WEB PALOMARES] Actualizar un teléfono de prueba',
    text: 'Cambiar el teléfono de la ficha de prueba.',
    newText: 'Cambiar el teléfono de la ficha de prueba.',
    authenticated: true,
    automatic: false,
    ...overrides,
  };
}

export const simulationPreview: PublicationObservation = {
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  pullRequest: 1,
  deploymentId: 'simulation-preview-1',
  previewUrl: 'https://preview.example.test/',
  checksPassed: true,
  previewAccessible: true,
  pullRequestOpen: true,
};

/** Synthetic end-to-end conversation. No email, Codex, Git or deployment operations. */
export function runSimulation(
  state: EditorState,
  context: WorkflowContext = systemContext,
): EditorState {
  if (state.requests.length > 0) {
    if (state.requests[0]?.messages[0]?.account !== 'simulation')
      throw new Error('Simulation requires a dedicated state directory.');
    return state;
  }
  let next = receiveMessage(state, simulatedMessage(1), simulationPolicy, context);
  const id = next.requests[0]?.id;
  if (!id) throw new Error('Simulation did not create its request.');
  next = askQuestion(next, id, '¿Qué teléfono debe aparecer en la ficha de prueba?', context);
  next = receiveMessage(
    next,
    simulatedMessage(2, {
      inReplyTo: '<simulation-1@example.test>',
      subject: 'Re: petición de prueba',
      text: 'Utiliza el teléfono ficticio 000 000 000.',
      newText: 'Utiliza el teléfono ficticio 000 000 000.',
    }),
    simulationPolicy,
    context,
  );
  next = queueRequest(next, id, context);
  next = startEditing(next, id, context);
  next = markChecking(next, id, '<simulation-2@example.test>', context);
  const code = context.code();
  next = offerPreview(
    next,
    id,
    '<simulation-2@example.test>',
    simulationPreview,
    'Cambio simulado del teléfono.',
    {
      ...context,
      code: () => code,
    },
  );
  const previewMail = next.outbox.at(-1);
  if (!previewMail) throw new Error('Simulation did not enqueue a Preview.');
  next = receiveMessage(
    next,
    simulatedMessage(3, {
      inReplyTo: previewMail.messageId,
      text: `APROBAR ${code}`,
      newText: `APROBAR ${code}`,
    }),
    simulationPolicy,
    context,
  );
  next = authorizePublication(next, id, simulationPreview, simulationPolicy, context);
  return markPublished(
    next,
    id,
    {
      headSha: simulationPreview.headSha,
      mergeSha: 'c'.repeat(40),
      productionSha: 'c'.repeat(40),
      ready: true,
      url: 'https://site.example.test/',
    },
    context,
  );
}
