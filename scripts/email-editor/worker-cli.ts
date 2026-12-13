import fs from 'node:fs/promises';
import path from 'node:path';
import dotenv from 'dotenv';
import { readMailTestConfiguration } from './config.ts';
import { EditorStore, StoreBusyError } from './store.ts';
import { runMailTest, assertMailboxState } from './mail-test.ts';
import { createTestInbox } from './imap.ts';
import { createTestSender } from './smtp.ts';
import { systemContext } from './core.ts';
import { readWorkerControls } from './worker-config.ts';
import { assertPrivateStorageOutsideGit, assertWorkerRuntime } from './worker-runtime.ts';
import { backupWorkerState } from './worker-backup.ts';
import { runAutomaticWorker } from './worker.ts';

async function main() {
  const args = process.argv.slice(2);
  if (
    args.length !== 1 ||
    !['--check-config', '--status', '--poll', '--work', '--backup'].includes(args[0] ?? '')
  )
    throw new Error('Invalid worker operation.');
  const root = path.resolve(import.meta.dirname, '../..');
  const envFile = process.env.WEB_EDIT_ENV_FILE ?? path.join(root, '.env');
  if (!path.isAbsolute(envFile)) throw new Error('Absolute environment path required.');
  const info = await fs.lstat(envFile);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077
  )
    throw new Error('Private environment file required.');
  dotenv.config({ path: envFile, quiet: true });
  const config = readMailTestConfiguration(process.env);
  const controls = readWorkerControls(process.env, config);
  const store = await EditorStore.open(config.stateDirectory);
  const state = await store.read();
  assertMailboxState(state, config);
  await assertPrivateStorageOutsideGit(config.stateDirectory, process.env);
  await assertPrivateStorageOutsideGit(controls.backupDirectory, process.env);
  if (args[0] === '--check-config' || args[0] === '--status') {
    const pinned = !!process.env.WEB_EDIT_RUNTIME_SHA;
    if (pinned) await assertWorkerRuntime(root, process.env.WEB_EDIT_RUNTIME_SHA, process.env);
    console.log(
      JSON.stringify({
        enabled: controls.enabled,
        publishEnabled: controls.publishEnabled,
        smtpEnabled: config.sendEnabled,
        pinned,
        initialized: !!state.mailbox,
        authorizedSenders: config.policy.allowedSenders.length,
        requests: state.requests.map((r) => ({ id: r.id, status: r.status })),
        haltedJobs: state.workerJobs.filter((j) => j.halted).length,
        uncertainMessages: state.outbox.filter((m) => m.status === 'uncertain').length,
      }),
    );
    return;
  }
  if (!controls.enabled) {
    console.log(JSON.stringify({ phase: 'paused' }));
    return;
  }
  await assertWorkerRuntime(root, process.env.WEB_EDIT_RUNTIME_SHA, process.env);
  if (!state.mailbox) throw new Error('Initialize the inbox explicitly before scheduling.');
  const backup = async () =>
    store.backupSession(async () =>
      backupWorkerState(await store.read(), config.stateDirectory, controls.backupDirectory),
    );
  if (args[0] === '--backup') {
    console.log(JSON.stringify({ backedUp: await backup() }));
    return;
  }
  const poll = async () => {
    const result = await runMailTest(
      'poll',
      store,
      config,
      createTestInbox(config),
      createTestSender(config),
    );
    await backup();
    return result;
  };
  if (args[0] === '--poll') {
    console.log(JSON.stringify({ operation: 'poll', ...(await poll()) }));
    return;
  }
  if (!config.sendEnabled) {
    console.log(JSON.stringify({ phase: 'smtp_paused' }));
    return;
  }
  const [
    { GitCodeWorkspace },
    { GitCodeDeliveryWorkspace },
    { GitHubVercelDelivery },
    { GitHubVercelPublication },
    { prepareWebsiteRequest },
    { deliverEmailRequest },
    { publishEmailRequest },
  ] = await Promise.all([
    import('./code-workspace.ts'),
    import('./code-delivery.ts'),
    import('./delivery-remote.ts'),
    import('./publication-remote.ts'),
    import('./code-preparation.ts'),
    import('./delivery.ts'),
    import('./publication.ts'),
  ]);
  const workspace = new GitCodeWorkspace(root, config.stateDirectory);
  const deliveryWorkspace = new GitCodeDeliveryWorkspace(root, config.stateDirectory);
  const remote = new GitHubVercelDelivery(config.stateDirectory);
  const domain = config.policy.ownAddress.split('@')[1];
  if (!domain) throw new Error('Missing outgoing domain.');
  const context = { ...systemContext, messageIdDomain: domain };
  const result = await runAutomaticWorker(
    store,
    config.policy,
    {
      poll,
      prepare: (id) => prepareWebsiteRequest(store, id, config.policy, workspace, context),
      deliver: (id) =>
        deliverEmailRequest(store, id, config.policy, deliveryWorkspace, remote, context),
      publish: (id) =>
        publishEmailRequest(
          store,
          id,
          config.policy,
          new GitHubVercelPublication(config.stateDirectory),
          async () => {
            const result = await runMailTest(
              'poll',
              store,
              { ...config, sendEnabled: false },
              createTestInbox(config),
              async () => {
                throw new Error('SMTP disabled in publication drain.');
              },
            );
            if (!result.caughtUp || result.uncertain)
              throw new Error('Publication inbox not ready.');
          },
          context,
        ),
    },
    controls.publishEnabled,
    controls.retries,
    context,
  );
  const [{ cleanupPublishedWorktree }, { GitPublishedWorktreeCleaner }] = await Promise.all([
    import('./worktree-cleanup.ts'),
    import('./worktree-removal.ts'),
  ]);
  const cleanup = ['idle', 'complete'].includes(result.phase)
    ? await cleanupPublishedWorktree(
        store,
        config.policy,
        new GitPublishedWorktreeCleaner(root, config.stateDirectory),
        context,
      )
    : { phase: 'idle' };
  if (cleanup.phase === 'retained') await poll();
  console.log(JSON.stringify({ ...result, cleanup: cleanup.phase }));
  if (['halted', 'smtp_uncertain'].includes(result.phase)) process.exitCode = 1;
}
main().catch((e: unknown) => {
  if (e instanceof StoreBusyError) {
    console.log(JSON.stringify({ phase: 'busy' }));
    return;
  }
  console.error(
    'Worker detenido: revisa configuración privada, runtime fijado, respaldos, autenticación y estado. No retires locks ni repitas efectos inciertos sin reconciliarlos.',
  );
  process.exitCode = 1;
});
