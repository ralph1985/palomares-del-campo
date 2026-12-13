import type { MailTestConfiguration } from './config.ts';
import { enqueue, getRequest, systemContext, transition, update } from './core.ts';
import { receiveMessage } from './inbox.ts';
import { inspectHeaders, normalizeSource } from './mime.ts';
import { maximumMailBytes, type TestInbox } from './mail-types.ts';
import { beginDelivery, confirmDelivery, recoverInterruptedDeliveries } from './outbox.ts';
import type { EditorStore } from './store.ts';
import type { EditorState, OutgoingMessage, WorkflowContext } from './types.ts';
import { askQuestion } from './workflow.ts';
import { testMailPayload } from './smtp.ts';
import { MailAuthenticationTemporaryError } from './dkim.ts';
import * as v from './validation.ts';
import { testQuestionMessage, testReplyMessage } from './messages.ts';
import { cancelObsoleteWorkerMessages } from './worker-outbox.ts';

export interface MailTestReport {
  caughtUp: boolean;
  initialized: boolean;
  inspected: number;
  admitted: number;
  skipped: number;
  sent: number;
  uncertain: number;
}

export class MailTestError extends Error {}

export function assertMailboxState(state: EditorState, config: MailTestConfiguration): void {
  if (
    (state.mailbox &&
      (state.mailbox.account !== config.account ||
        state.mailbox.mailbox !== config.imap.mailbox)) ||
    state.requests.some(
      (request) =>
        !(
          config.mode !== 'mail-test'
            ? [
                'received',
                'clarifying',
                'queued',
                'editing',
                'checking',
                'awaiting_approval',
                'publishing',
                'published',
                'blocked',
              ]
            : ['received', 'clarifying', 'blocked']
        ).includes(request.status) ||
        (config.mode === 'mail-test' &&
          (request.review !== null || request.reviewHistory.length > 0)) ||
        (config.mode === 'mail-test' && request.publication !== null) ||
        (config.mode !== 'worker' && request.participant !== config.testSender) ||
        request.messages.some(
          (message) => message.account !== config.account || !message.sourceHash,
        ),
    )
  ) {
    throw new MailTestError('El estado debe ser exclusivo de esta cuenta y remitente de prueba.');
  }
}

export async function runMailTest(
  operation: 'initialize' | 'poll',
  store: EditorStore,
  config: MailTestConfiguration,
  inbox: TestInbox,
  send: (message: OutgoingMessage) => Promise<void>,
  context: WorkflowContext = systemContext,
): Promise<MailTestReport> {
  return store.mailSession(async () => {
    const report: MailTestReport = {
      caughtUp: false,
      initialized: false,
      inspected: 0,
      admitted: 0,
      skipped: 0,
      sent: 0,
      uncertain: 0,
    };
    const domain = config.policy.ownAddress.split('@')[1];
    if (!domain) throw new Error('Missing outgoing Message-ID domain.');
    const runtime = { ...context, messageIdDomain: domain };
    let state = await store.read();
    assertMailboxState(state, config);
    if (
      operation === 'poll' &&
      config.authMode === 'trusted-headers' &&
      !config.authHeadersVerified
    ) {
      throw new MailTestError(
        'Pendiente verificar la confianza de las cabeceras de autenticación del proveedor.',
      );
    }
    if (operation === 'poll' && !state.mailbox)
      throw new MailTestError('Inicializa el buzón antes de consultar mensajes.');
    if (
      operation === 'initialize' &&
      (state.mailbox || state.requests.length || state.receipts.length || state.outbox.length)
    ) {
      throw new MailTestError(
        'La inicialización requiere estado vacío y no reinicia un cursor existente.',
      );
    }
    try {
      const mailbox = await inbox.open();
      v.integer(mailbox.uidValidity, 1);
      v.integer(mailbox.uidNext, 1);
      if (mailbox.readOnly !== true) throw new Error('Mailbox must be opened read-only.');
      if (operation === 'initialize') {
        await store.transact((current) => {
          if (
            current.mailbox ||
            current.requests.length ||
            current.receipts.length ||
            current.outbox.length
          ) {
            throw new MailTestError(
              'El estado cambió durante la inicialización; no se ha reiniciado el cursor.',
            );
          }
          return update(current, (draft) => {
            draft.mailbox = {
              account: config.account,
              mailbox: config.imap.mailbox,
              uidValidity: mailbox.uidValidity,
              lastUid: mailbox.uidNext - 1,
            };
          });
        });
        report.initialized = true;
        report.caughtUp = true;
        return report;
      }
      const cursor = state.mailbox;
      if (!cursor || cursor.uidValidity !== mailbox.uidValidity)
        throw new MailTestError(
          'UIDVALIDITY ha cambiado: hay que reconciliar el buzón antes de continuar.',
        );
      if (mailbox.uidNext <= cursor.lastUid)
        throw new MailTestError('UIDNEXT retrocedió: revisa el estado del buzón.');
      state = await store.transact(recoverInterruptedDeliveries);
      const upperUid = Math.min(mailbox.uidNext - 1, cursor.lastUid + 250);
      report.caughtUp = upperUid === mailbox.uidNext - 1;
      if (upperUid > cursor.lastUid) {
        const messages = await inbox.headers(cursor.lastUid + 1, upperUid);
        if (messages.length > 250) throw new Error('IMAP header batch exceeded the range limit.');
        v.unique(messages.map((message) => String(v.integer(message.uid, 1))));
        for (const metadata of messages.sort((a, b) => a.uid - b.uid)) {
          v.integer(metadata.size);
          if (
            metadata.uid <= cursor.lastUid ||
            metadata.uid > upperUid ||
            !(metadata.headers instanceof Uint8Array)
          ) {
            throw new Error('IMAP returned invalid header metadata.');
          }
          report.inspected += 1;
          state = await store.read();
          assertMailboxState(state, config);
          let admitted = false;
          if (
            metadata.size <= maximumMailBytes &&
            (await inspectHeaders(metadata.headers, config, state))
          ) {
            const source = await inbox.source(metadata.uid);
            if (source && source.byteLength <= maximumMailBytes) {
              const sourceHash = await store.saveSource(source);
              let incoming;
              try {
                incoming = await normalizeSource(
                  source,
                  {
                    uid: metadata.uid,
                    uidValidity: cursor.uidValidity,
                    sourceHash,
                  },
                  config,
                  state,
                );
              } catch (error) {
                if (error instanceof MailAuthenticationTemporaryError) throw error;
                incoming = null;
              }
              if (incoming) {
                const normalized = incoming;
                state = await store.transact((current) => {
                  let next = receiveMessage(current, normalized, config.policy, runtime);
                  // A replay/reindex does not enqueue another response to the same input.
                  const request = next.requests.find((item) =>
                    item.messages.some((message) => message.messageId === normalized.messageId),
                  );
                  if (request?.status === 'received' && config.mode === 'mail-test') {
                    if (request.messages.length === 1) {
                      next = askQuestion(next, request.id, testQuestionMessage, runtime);
                    } else {
                      next = update(next, (draft) => {
                        const currentRequest = getRequest(draft, request.id);
                        transition(
                          currentRequest,
                          'clarifying',
                          'mail-test-reply-confirmed',
                          runtime,
                        );
                        enqueue(draft, currentRequest, testReplyMessage, runtime);
                      });
                    }
                  }
                  return advanceCursor(next, metadata.uid);
                });
                admitted = true;
              }
            }
          }
          if (admitted) report.admitted += 1;
          else {
            report.skipped += 1;
            state = await store.transact((current) => advanceCursor(current, metadata.uid));
          }
        }
        state = await store.transact((current) => advanceCursor(current, upperUid));
      }
      if (config.mode === 'worker')
        state = await store.transact((current) =>
          cancelObsoleteWorkerMessages(current, config.policy),
        );
      if (config.sendEnabled && !state.outbox.some((message) => message.status === 'uncertain')) {
        for (const message of state.outbox
          .filter((item) => item.status === 'pending')
          .slice(0, 20)) {
          const current = await store.read();
          assertMailboxState(current, config);
          const request = getRequest(current, message.requestId);
          if (!request.messages.some((input) => input.messageId === message.inReplyTo))
            throw new Error('Unbound outgoing test message.');
          testMailPayload(config, message);
          await store.transact((draft) => beginDelivery(draft, message.id));
          try {
            await send(message);
          } catch {
            await store.transact(recoverInterruptedDeliveries);
            // Stop the batch after an uncertain send; never retry it automatically.
            break;
          }
          await store.transact((draft) => confirmDelivery(draft, message.id));
          report.sent += 1;
        }
      }
      state = await store.read();
      report.uncertain = state.outbox.filter((message) => message.status === 'uncertain').length;
      return report;
    } finally {
      await inbox.close();
    }
  });
}

function advanceCursor(state: EditorState, uid: number): EditorState {
  if (!state.mailbox) throw new Error('Missing initialized mailbox cursor.');
  if (state.mailbox.lastUid >= uid) return state;
  return update(state, (draft) => {
    if (!draft.mailbox) throw new Error('Missing initialized mailbox cursor.');
    draft.mailbox.lastUid = uid;
  });
}
