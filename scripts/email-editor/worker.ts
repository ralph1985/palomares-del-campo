import { enqueue, getRequest, systemContext, update } from './core.ts';
import type { EditorStore } from './store.ts';
import type { EditorPolicy, EditorState, WorkerJob, WorkflowContext } from './types.ts';
import type { MailTestReport } from './mail-test.ts';
import { workerJobKey } from './worker-schema.ts';

export type WorkerTask = Pick<
  WorkerJob,
  'requestId' | 'sourceMessageId' | 'operation' | 'checkpoint' | 'generation'
>;
export interface WorkerOperations {
  poll(): Promise<MailTestReport>;
  prepare(id: string): Promise<{ preparationId: string | null; status: string }>;
  deliver(preparationId: string): Promise<string>;
  publish(id: string): Promise<string>;
}
export function selectWorkerTask(
  state: EditorState,
  policy: EditorPolicy,
  publishEnabled: boolean,
): WorkerTask | null {
  const allowed = (id: string) => {
    const r = state.requests.find((r) => r.id === id);
    return !!r && policy.allowedSenders.includes(r.participant);
  };
  const task = (
    id: string,
    operation: WorkerTask['operation'],
    checkpoint: string,
    source?: string,
  ): WorkerTask => {
    const r = getRequest(state, id);
    const message = source ?? r.messages.at(-1)?.messageId;
    if (!message) throw new Error('Missing worker input.');
    const generation = state.preparations.filter(
      (p) => p.requestId === id && p.sourceMessageId === message && p.status === 'superseded',
    ).length;
    return {
      requestId: id,
      sourceMessageId: message,
      operation,
      checkpoint,
      ...(generation ? { generation } : {}),
    };
  };
  const publication = state.publications.find((p) => !['complete', 'blocked'].includes(p.phase));
  if (publication)
    return task(
      publication.requestId,
      allowed(publication.requestId) ? 'publish' : 'manual',
      publication.phase,
      publication.review.approvedBy ?? undefined,
    );
  const active = state.requests.find((r) =>
    ['editing', 'checking', 'publishing'].includes(r.status),
  );
  if (active) {
    if (!allowed(active.id) || active.status === 'publishing')
      return task(active.id, 'manual', active.status);
    const p = state.preparations.find(
      (p) =>
        p.requestId === active.id &&
        p.sourceMessageId === active.messages.at(-1)?.messageId &&
        p.status !== 'superseded',
    );
    if (active.status === 'editing' && p && ['planning', 'planned'].includes(p.status))
      return task(active.id, 'prepare', p.status);
    const d = state.deliveries.find((d) => d.preparationId === p?.id);
    if (
      active.status === 'checking' &&
      p?.status === 'prepared' &&
      (!d || !['failed', 'superseded', 'offered'].includes(d.phase))
    )
      return task(active.id, 'deliver', d?.phase ?? 'validating');
    return task(active.id, 'manual', active.status);
  }
  const approved = state.requests.find(
    (r) =>
      allowed(r.id) &&
      r.status === 'awaiting_approval' &&
      r.review?.approvedBy &&
      !r.review.consumed,
  );
  if (approved && publishEnabled)
    return task(approved.id, 'publish', 'approved', approved.review?.approvedBy ?? undefined);
  const next = state.requests.find(
    (r) => allowed(r.id) && ['received', 'queued'].includes(r.status),
  );
  return next ? task(next.id, 'prepare', next.status) : null;
}

/** At most preparation + delivery; each CI/production query runs once per scheduled invocation. */
export async function runAutomaticWorker(
  store: EditorStore,
  policy: EditorPolicy,
  operations: WorkerOperations,
  publishEnabled: boolean,
  retryLimit = 3,
  context: WorkflowContext = systemContext,
): Promise<{ phase: string; requestId?: string }> {
  if (!Number.isInteger(retryLimit) || retryLimit < 1 || retryLimit > 5)
    throw new Error('Invalid worker retry limit.');
  return store.workerSession(async () => {
    const mail = await operations.poll();
    if (!mail.caughtUp || mail.uncertain)
      return { phase: mail.uncertain ? 'smtp_uncertain' : 'mail_backlog' };
    let result: { phase: string; requestId?: string } = { phase: 'idle' };
    for (let step = 0; step < 2; step += 1) {
      let state = await store.read();
      const task = selectWorkerTask(state, policy, publishEnabled);
      if (!task) break;
      const now = Date.parse(context.now());
      if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid worker clock.');
      const key = workerJobKey(task);
      let job = state.workerJobs.find((j) => workerJobKey(j) === key);
      if (job?.halted) return { phase: 'halted', requestId: task.requestId };
      if (job && job.nextAttemptAt > now) return { phase: 'backoff', requestId: task.requestId };
      if (!job) {
        state = await store.transact((s) =>
          update(s, (d) => {
            d.workerJobs.push({
              ...task,
              startedAt: now,
              failures: 0,
              nextAttemptAt: 0,
              halted: false,
            });
          }),
        );
        job = state.workerJobs.find((j) => workerJobKey(j) === key);
      }
      if (!job) throw new Error('Missing worker checkpoint.');
      const stop = async () => {
        await store.transact((s) =>
          update(s, (draft) => {
            const target = draft.workerJobs.find((j) => workerJobKey(j) === key);
            if (!target || target.halted) return;
            target.halted = true;
            enqueue(
              draft,
              getRequest(draft, task.requestId),
              `El worker ha detenido ${task.operation} para la solicitud ${task.requestId}. Revisa el estado privado y los efectos remotos antes de reanudar; no repitas operaciones inciertas.`,
              context,
              policy.adminAddress,
            );
            if (
              getRequest(draft, task.requestId).status !== 'published' &&
              policy.allowedSenders.includes(getRequest(draft, task.requestId).participant)
            )
              enqueue(
                draft,
                getRequest(draft, task.requestId),
                'El proceso necesita una revisión del responsable para continuar. He conservado tu solicitud y el avance; te avisaré en este mismo hilo.',
                context,
              );
          }),
        );
        return { phase: 'halted', requestId: task.requestId };
      };
      if (task.operation === 'manual' || now - job.startedAt > 2 * 60 * 60 * 1000) {
        result = await stop();
        break;
      }
      let phase: string;
      try {
        if (task.operation === 'prepare') phase = (await operations.prepare(task.requestId)).status;
        else if (task.operation === 'publish') phase = await operations.publish(task.requestId);
        else {
          const current = getRequest(state, task.requestId);
          const p = state.preparations.find(
            (p) =>
              p.requestId === current.id &&
              p.sourceMessageId === current.messages.at(-1)?.messageId &&
              p.status === 'prepared',
          );
          if (!p) throw new Error('Missing delivery preparation.');
          phase = await operations.deliver(p.id);
        }
      } catch {
        phase = 'deferred';
      }
      if (phase === 'deferred') {
        const updated = await store.transact((s) =>
          update(s, (d) => {
            const j = d.workerJobs.find((j) => workerJobKey(j) === key);
            if (!j) throw new Error('Missing worker job.');
            j.failures += 1;
            j.nextAttemptAt = now + Math.min(60, 5 * 2 ** (j.failures - 1)) * 60000;
          }),
        );
        const failures =
          updated.workerJobs.find((j) => workerJobKey(j) === key)?.failures ?? retryLimit;
        result =
          failures >= retryLimit ? await stop() : { phase: 'deferred', requestId: task.requestId };
        break;
      }
      result = { phase, requestId: task.requestId };
      if (task.operation !== 'prepare' || phase !== 'prepared') break;
    }
    // The independent mail cron remains available while long work runs; this also flushes fresh results.
    await operations.poll();
    return result;
  });
}
