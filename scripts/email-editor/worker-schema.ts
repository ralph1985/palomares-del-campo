import type { EditorState, WorkerJob } from './types.ts';
import * as v from './validation.ts';
export const workerJobKey = (
  job: Pick<WorkerJob, 'requestId' | 'sourceMessageId' | 'operation' | 'checkpoint' | 'generation'>,
) =>
  JSON.stringify([
    job.requestId,
    job.sourceMessageId,
    job.operation,
    job.checkpoint,
    job.generation ?? 0,
  ]);
export function parseWorkerJob(input: unknown): WorkerJob {
  const x = v.record(input);
  const job = {
    ...(x.generation === undefined ? {} : { generation: v.integer(x.generation) }),
    requestId: v.identifier(x.requestId),
    sourceMessageId: v.messageId(x.sourceMessageId),
    operation: v.choice(x.operation, ['prepare', 'deliver', 'publish', 'manual']),
    checkpoint: v.matching(x.checkpoint, /^[a-z_]{1,60}$/),
    startedAt: v.integer(x.startedAt),
    failures: v.integer(x.failures),
    nextAttemptAt: v.integer(x.nextAttemptAt),
    halted: v.boolean(x.halted),
  };
  if (job.failures > 5) throw new Error('Invalid worker retry count.');
  return job;
}
export function assertWorkerJobs(state: EditorState): void {
  v.unique(state.workerJobs.map(workerJobKey));
  for (const job of state.workerJobs)
    if (
      !state.requests.some(
        (r) =>
          r.id === job.requestId && r.messages.some((m) => m.messageId === job.sourceMessageId),
      )
    )
      throw new Error('Worker job lacks its source input.');
}
