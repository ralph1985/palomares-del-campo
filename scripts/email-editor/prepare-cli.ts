import path from 'node:path';
import dotenv from 'dotenv';
import { readMailTestConfiguration } from './config.ts';
import { systemContext } from './core.ts';
import { assertMailboxState } from './mail-test.ts';
import { EditorStore } from './store.ts';
import { identifier } from './validation.ts';

async function main(): Promise<void> {
  const root = path.resolve(import.meta.dirname, '../..');
  dotenv.config({ path: path.join(root, '.env.local'), quiet: true });
  dotenv.config({ path: path.join(root, '.env'), quiet: true });
  const args = process.argv.slice(2);
  const listing = args.length === 1 && args[0] === '--list';
  if (!listing && (args.length !== 2 || args[0] !== '--request'))
    throw new Error('Invalid preparation arguments.');
  // This command is explicit local preparation; it never creates an SMTP transport.
  const config = readMailTestConfiguration(process.env);
  const store = await EditorStore.open(config.stateDirectory);
  const state = await store.read();
  if (listing) {
    console.log(
      JSON.stringify({
        requests: state.requests.map((request) => ({ id: request.id, status: request.status })),
      }),
    );
    return;
  }
  if (config.mode !== 'prepare') throw new Error('Preparation mode is required.');
  const id = identifier(args[1]);
  assertMailboxState(state, config);
  const [{ GitEditorialWorkspace }, { prepareEmailRequest }, { planEditorialChange }] =
    await Promise.all([
      import('./worktree.ts'),
      import('./preparation.ts'),
      import('./editorial-planner.ts'),
    ]);
  const workspace = new GitEditorialWorkspace(root, config.stateDirectory);
  const domain = config.policy.ownAddress.split('@')[1];
  if (!domain) throw new Error('Missing outgoing Message-ID domain.');
  const result = await prepareEmailRequest(
    store,
    id,
    config.policy,
    workspace,
    (snapshot, conversation) => planEditorialChange(snapshot, conversation),
    { ...systemContext, messageIdDomain: domain },
  );
  console.log(JSON.stringify({ preparationId: result.preparationId, status: result.status }));
  if (result.status === 'failed' || result.status === 'blocked') process.exitCode = 1;
}

main().catch(() => {
  console.error(
    'Preparación detenida. Revisa el identificador, la autorización, el estado privado, los locks y el repositorio. No se ha publicado ni enviado correo.',
  );
  process.exitCode = 1;
});
