import path from 'node:path';
import dotenv from 'dotenv';
import { readMailTestConfiguration } from './config.ts';
import { EditorStore } from './store.ts';
import { assertMailboxState, runMailTest } from './mail-test.ts';
import { createTestInbox } from './imap.ts';
import { systemContext } from './core.ts';
import { identifier } from './validation.ts';

async function main(): Promise<void> {
  const root = path.resolve(import.meta.dirname, '../..');
  dotenv.config({ path: path.join(root, '.env.local'), quiet: true });
  dotenv.config({ path: path.join(root, '.env'), quiet: true });
  const config = readMailTestConfiguration(process.env);
  const flag = process.env.WEB_EDIT_PUBLISH_ENABLED ?? 'false';
  if (!['true', 'false'].includes(flag) || config.mode !== 'prepare')
    throw new Error('Invalid publication mode.');
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check-config') {
    console.log(JSON.stringify({ publicationEnabled: flag === 'true', smtp: false }));
    return;
  }
  if (flag !== 'true' || args.length !== 2 || args[0] !== '--request')
    throw new Error('Explicit publication flag and request required.');
  const id = identifier(args[1]);
  const store = await EditorStore.open(config.stateDirectory);
  const state = await store.read();
  assertMailboxState(state, config);
  if (!state.requests.some((r) => r.id === id)) throw new Error('Unknown request.');
  const [{ publishEmailRequest }, { GitHubVercelPublication }] = await Promise.all([
    import('./publication.ts'),
    import('./publication-remote.ts'),
  ]);
  const domain = config.policy.ownAddress.split('@')[1];
  if (!domain) throw new Error('Missing outgoing domain.');
  const phase = await publishEmailRequest(
    store,
    id,
    config.policy,
    new GitHubVercelPublication(config.stateDirectory),
    async () => {
      const report = await runMailTest(
        'poll',
        store,
        { ...config, sendEnabled: false },
        createTestInbox(config),
        async () => {
          throw new Error('SMTP forbidden in publisher.');
        },
      );
      if (!report.caughtUp || report.uncertain)
        throw new Error('Mailbox is not ready for publication.');
    },
    { ...systemContext, messageIdDomain: domain },
  );
  console.log(JSON.stringify({ requestId: id, phase, smtp: false }));
  if (['blocked', 'deferred'].includes(phase)) process.exitCode = 1;
}
main().catch(() => {
  console.error(
    'Publicación detenida. Revisa configuración, aprobación, protecciones y estado privado. Puede haber una fusión pendiente de reconciliación; no la repitas manualmente. Este comando no envía correo.',
  );
  process.exitCode = 1;
});
