import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorStore } from '../../scripts/email-editor/store.ts';
import {
  runAutomaticWorker,
  selectWorkerTask,
  type WorkerOperations,
} from '../../scripts/email-editor/worker.ts';
import { cancelObsoleteWorkerMessages } from '../../scripts/email-editor/worker-outbox.ts';
import { backupWorkerState } from '../../scripts/email-editor/worker-backup.ts';
import { readWorkerControls } from '../../scripts/email-editor/worker-config.ts';
import { parseState } from '../../scripts/email-editor/schema.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import { prepareEmailRequest } from '../../scripts/email-editor/preparation.ts';
import { deliverEmailRequest } from '../../scripts/email-editor/delivery.ts';
import { publishEmailRequest } from '../../scripts/email-editor/publication.ts';
import { simulationPolicy, simulationPreview } from '../../scripts/email-editor/simulation.ts';
import {
  received,
  requestId,
  testContext,
  previewReady,
  reply,
  latestCode,
} from '../fixtures/email-editor.ts';
import { editorialSources, editorialDecision } from '../fixtures/editorial-workspace.ts';
import { publicationHarness } from '../fixtures/email-editor-publication.ts';
import { mailConfig, testMailEnvironment } from '../fixtures/email-editor-mail.ts';
import { productionSiteUrl } from '../../scripts/email-editor/publication-evidence.ts';
import { blockedMessage, publishedMessage } from '../../scripts/email-editor/messages.ts';
import { parseWorkerJob, assertWorkerJobs } from '../../scripts/email-editor/worker-schema.ts';
import { startEditing, queueRequest } from '../../scripts/email-editor/workflow.ts';

let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'email-worker-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
const report = {
  initialized: true,
  inspected: 0,
  admitted: 0,
  sent: 0,
  uncertain: 0,
  caughtUp: true,
  skipped: 0,
};
function operations(): WorkerOperations {
  return {
    poll: vi.fn(async () => report),
    prepare: vi.fn(async () => ({ preparationId: null, status: 'deferred' })),
    deliver: vi.fn(async () => 'deferred'),
    publish: vi.fn(async () => 'deferred'),
  };
}

describe('scheduled email editor', () => {
  it('halts incomplete legacy work and rejects invalid retry limits or clock values', async () => {
    const context = testContext();
    const store = await EditorStore.open(path.join(temporary, 'state'));
    const initial = received(context);
    const id = requestId(initial);
    await store.transact(() => startEditing(queueRequest(initial, id, context), id, context));
    expect(selectWorkerTask(await store.read(), simulationPolicy, true)?.operation).toBe('manual');
    expect(
      (await runAutomaticWorker(store, simulationPolicy, operations(), true, 3, context)).phase,
    ).toBe('halted');
    await expect(
      runAutomaticWorker(store, simulationPolicy, operations(), true, 0, context),
    ).rejects.toThrow('retry');
    await expect(
      runAutomaticWorker(store, simulationPolicy, operations(), true, 3, {
        ...context,
        now: () => 'invalid',
      }),
    ).rejects.toThrow('clock');
  });
  it('rejects forged job relationships and excessive failure counters', () => {
    const state = received(testContext());
    const job = {
      requestId: requestId(state),
      sourceMessageId: '<simulation-1@example.test>',
      operation: 'prepare',
      checkpoint: 'received',
      startedAt: 1,
      failures: 6,
      nextAttemptAt: 0,
      halted: false,
    };
    expect(() => parseWorkerJob(job)).toThrow('retry');
    const parsed = parseWorkerJob({
      ...job,
      failures: 0,
      sourceMessageId: '<absent@example.test>',
    });
    expect(() => assertWorkerJobs({ ...state, workerJobs: [parsed] })).toThrow('source');
  });
  it('preserves valid publication notices and cancels stale or malformed pending notices', async () => {
    const state = previewReady(testContext());
    const request = state.requests[0];
    const message = state.outbox.at(-1);
    if (!request || !message || !request.review) throw new Error('Missing fixture');
    message.text = 'Tu cambio está listo para revisar.\nAPROBAR invalid\n';
    expect(cancelObsoleteWorkerMessages(state, simulationPolicy).outbox.at(-1)?.status).toBe(
      'cancelled',
    );
    message.text = 'Tu cambio está listo para revisar.\nAPROBAR ' + 'f'.repeat(32) + '\n';
    expect(cancelObsoleteWorkerMessages(state, simulationPolicy).outbox.at(-1)?.status).toBe(
      'cancelled',
    );
    message.text = blockedMessage;
    expect(cancelObsoleteWorkerMessages(state, simulationPolicy).outbox.at(-1)?.status).toBe(
      'cancelled',
    );
    const h = await publicationHarness(temporary);
    await h.run();
    const published = await h.store.read();
    const current = published.requests[0];
    const notice = published.outbox.find((m) => m.text.startsWith('El cambio ya está publicado'));
    if (!current?.publication || !notice) throw new Error('Missing publication');
    expect(
      cancelObsoleteWorkerMessages(published, simulationPolicy).outbox.find(
        (m) => m.id === notice.id,
      )?.status,
    ).toBe('pending');
    notice.text = publishedMessage('https://other.example.test/');
    expect(
      cancelObsoleteWorkerMessages(published, simulationPolicy).outbox.find(
        (m) => m.id === notice.id,
      )?.status,
    ).toBe('cancelled');
    message.text = publishedMessage(productionSiteUrl);
    expect(cancelObsoleteWorkerMessages(state, simulationPolicy).outbox.at(-1)?.status).toBe(
      'cancelled',
    );
  });
  it('refuses unsafe backup permissions, links and damaged original input', async () => {
    const state = received(testContext());
    const source = path.join(temporary, 'state');
    const backup = path.join(temporary, 'backup');
    const store = await EditorStore.open(source);
    await fs.mkdir(backup, { mode: 0o700 });
    await fs.chmod(backup, 0o755);
    await expect(backupWorkerState(state, source, backup, 0)).rejects.toThrow('Unsafe');
    await fs.chmod(backup, 0o700);
    const link = path.join(temporary, 'link');
    await fs.symlink(backup, link);
    await expect(backupWorkerState(state, source, link, 0)).rejects.toThrow('Unsafe');
    const hash = await store.saveSource(Buffer.from('original'));
    const message = state.requests[0]?.messages[0];
    if (!message) throw new Error('Missing fixture');
    message.sourceHash = hash;
    await fs.writeFile(path.join(source, 'sources', hash + '.eml'), 'changed');
    await expect(backupWorkerState(state, source, backup, 0)).rejects.toThrow('Original hash');
    delete message.sourceHash;
    await backupWorkerState(state, source, backup, 3600000);
    await fs.chmod(path.join(backup, '1970010101', 'state.json'), 0o644);
    await expect(backupWorkerState(state, source, backup, 3600000)).rejects.toThrow(
      'Unsafe backup input',
    );
  });
  it('prepares and delivers once, waits for approval, then publishes through the guarded publisher', async () => {
    const context = testContext();
    const store = await EditorStore.open(path.join(temporary, 'state'));
    await store.transact(() => received(context));
    const id = requestId(await store.read());
    const op = operations();
    op.prepare = vi.fn((id: string) =>
      prepareEmailRequest(
        store,
        id,
        simulationPolicy,
        {
          main: async () => ({ sha: simulationPreview.baseSha, sources: editorialSources }),
          sourcesAt: async () => editorialSources,
          apply: async () => undefined,
        },
        async () => editorialDecision,
        context,
      ),
    );
    op.deliver = vi.fn((id: string) =>
      deliverEmailRequest(
        store,
        id,
        simulationPolicy,
        {
          validate: async () => 'c'.repeat(40),
          commit: async () => simulationPreview.headSha,
          push: async () => undefined,
        },
        {
          pullRequest: async () => ({
            number: simulationPreview.pullRequest,
            url: `https://github.com/ralph1985/palomares-del-campo/pull/${simulationPreview.pullRequest}`,
          }),
          observe: async () => simulationPreview,
        },
        context,
      ),
    );
    expect((await runAutomaticWorker(store, simulationPolicy, op, true, 3, context)).phase).toBe(
      'offered',
    );
    expect((await store.read()).requests[0]?.status).toBe('awaiting_approval');
    expect((await runAutomaticWorker(store, simulationPolicy, op, true, 3, context)).phase).toBe(
      'idle',
    );
    expect(op.prepare).toHaveBeenCalledTimes(1);
    expect(op.deliver).toHaveBeenCalledTimes(1);
    expect(op.publish).not.toHaveBeenCalled();
    await store.transact((s) =>
      receiveMessage(s, reply(s, 2, `APROBAR ${latestCode(s)}`), simulationPolicy, context),
    );
    expect(selectWorkerTask(await store.read(), simulationPolicy, false)).toBeNull();
    const remote = {
      preflight: async () => simulationPreview,
      merge: vi.fn(async () => undefined),
      reconcile: async () => 'd'.repeat(40),
      production: async () => ({ url: productionSiteUrl, deploymentId: 'dpl_production' }),
      backport: async () => 'https://github.com/ralph1985/palomares-del-campo/pull/43',
    };
    op.publish = (id) =>
      publishEmailRequest(store, id, simulationPolicy, remote, async () => undefined, context);
    await runAutomaticWorker(store, simulationPolicy, op, true, 3, context);
    expect((await store.read()).requests[0]?.status).toBe('published');
    await runAutomaticWorker(store, simulationPolicy, op, true, 3, context);
    expect(remote.merge).toHaveBeenCalledTimes(1);
    expect(id).toBe(requestId(await store.read()));
  });
  it('persists backoff, caps failures and sends the stop notification once', async () => {
    const context = testContext();
    let now = Date.parse(context.now());
    context.now = () => new Date(now).toISOString();
    const store = await EditorStore.open(path.join(temporary, 'state'));
    await store.transact(() => received(context));
    const op = operations();
    expect((await runAutomaticWorker(store, simulationPolicy, op, true, 2, context)).phase).toBe(
      'deferred',
    );
    expect((await runAutomaticWorker(store, simulationPolicy, op, true, 2, context)).phase).toBe(
      'backoff',
    );
    expect(op.prepare).toHaveBeenCalledTimes(1);
    now += 5 * 60000;
    expect((await runAutomaticWorker(store, simulationPolicy, op, true, 2, context)).phase).toBe(
      'halted',
    );
    const count = (await store.read()).outbox.length;
    expect((await runAutomaticWorker(store, simulationPolicy, op, true, 2, context)).phase).toBe(
      'halted',
    );
    expect((await store.read()).outbox).toHaveLength(count);
    expect(op.prepare).toHaveBeenCalledTimes(2);
    expect(parseState(await store.read()).workerJobs[0]?.failures).toBe(2);
  });
  it('does no work before inbox reconciliation or with uncertain SMTP', async () => {
    const store = await EditorStore.open(path.join(temporary, 'state'));
    await store.transact(() => received(testContext()));
    const op = operations();
    op.poll = vi.fn(async () => ({ ...report, caughtUp: false }));
    expect((await runAutomaticWorker(store, simulationPolicy, op, true)).phase).toBe(
      'mail_backlog',
    );
    op.poll = vi.fn(async () => ({ ...report, uncertain: 1 }));
    expect((await runAutomaticWorker(store, simulationPolicy, op, true)).phase).toBe(
      'smtp_uncertain',
    );
    expect(op.prepare).not.toHaveBeenCalled();
  });
  it('excludes a second worker while allowing the independent mail lease', async () => {
    const store = await EditorStore.open(path.join(temporary, 'state'));
    await store.workerSession(async () => {
      await expect(
        runAutomaticWorker(store, simulationPolicy, operations(), true),
      ).rejects.toThrow();
      expect(await store.mailSession(async () => 42)).toBe(42);
    });
  });
  it('reconciles an existing publication even when new publication is paused', async () => {
    const h = await publicationHarness(temporary);
    h.remote.merge.mockRejectedValueOnce(new Error('Lost response'));
    await h.run();
    const state = await h.store.read();
    expect(selectWorkerTask(state, simulationPolicy, false)?.operation).toBe('publish');
    expect(
      selectWorkerTask(
        state,
        { ...simulationPolicy, allowedSenders: ['revoked@example.test'] },
        true,
      )?.operation,
    ).toBe('manual');
  });
  it('cancels a superseded review before SMTP, preserves a current review and sent history', () => {
    const context = testContext();
    let state = previewReady(context);
    expect(cancelObsoleteWorkerMessages(state, simulationPolicy).outbox.at(-1)?.status).toBe(
      'pending',
    );
    state = receiveMessage(
      state,
      reply(state, 2, 'Cambia también el título.'),
      simulationPolicy,
      context,
    );
    expect(
      cancelObsoleteWorkerMessages(state, simulationPolicy).outbox.find((m) =>
        m.text.startsWith('Tu cambio'),
      )?.status,
    ).toBe('cancelled');
    const original = previewReady(testContext());
    const message = original.outbox.at(-1);
    if (!message) throw new Error('Missing fixture');
    message.status = 'sent';
    expect(
      cancelObsoleteWorkerMessages(original, {
        ...simulationPolicy,
        allowedSenders: ['other@example.test'],
      }).outbox.at(-1)?.status,
    ).toBe('sent');
  });
  it('requires explicit worker flags, DKIM and a separate backup directory', () => {
    const config = { ...mailConfig(), mode: 'worker' as const, authMode: 'dkim' as const };
    expect(() => readWorkerControls({}, config)).toThrow();
    const env = { ...testMailEnvironment, WEB_EDIT_BACKUP_DIR: path.join(temporary, 'backup') };
    expect(readWorkerControls(env, config).enabled).toBe(false);
    expect(() => readWorkerControls({ ...env, WEB_EDIT_WORKER_ENABLED: 'yes' }, config)).toThrow();
    expect(() => readWorkerControls(env, { ...config, authMode: 'trusted-headers' })).toThrow();
  });
  it('keeps hourly private snapshots and hashed originals without copying credentials', async () => {
    const store = await EditorStore.open(path.join(temporary, 'state'));
    let state = received(testContext());
    const raw = Buffer.from('Original email');
    const hash = await store.saveSource(raw);
    const message = state.requests[0]?.messages[0];
    if (!message) throw new Error('Missing fixture');
    message.sourceHash = hash;
    state = await store.transact(() => state);
    const backup = path.join(temporary, 'backup');
    await fs.mkdir(backup, { mode: 0o700 });
    await fs.writeFile(path.join(temporary, 'state', '.env'), 'SHOULD_NOT_COPY=true', {
      mode: 0o600,
    });
    expect(await backupWorkerState(state, path.join(temporary, 'state'), backup, 0)).toBe(true);
    expect(await backupWorkerState(state, path.join(temporary, 'state'), backup, 1)).toBe(false);
    expect(await backupWorkerState(state, path.join(temporary, 'state'), backup, 3600000)).toBe(
      true,
    );
    expect(await fs.readdir(backup)).toEqual(['1970010100', '1970010101', 'sources']);
    const snapshot = path.join(backup, '1970010100', 'state.json');
    expect(parseState(JSON.parse(await fs.readFile(snapshot, 'utf8'))).requests).toEqual(
      state.requests,
    );
    expect((await fs.stat(snapshot)).mode & 0o077).toBe(0);
    expect(await fs.readFile(path.join(backup, 'sources', `${hash}.eml`))).toEqual(raw);
    await fs.writeFile(path.join(backup, 'sources', `${hash}.eml`), 'damaged');
    await expect(
      backupWorkerState(state, path.join(temporary, 'state'), backup, 7200000),
    ).rejects.toThrow('hash mismatch');
  });
});
