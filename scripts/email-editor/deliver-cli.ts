import path from 'node:path';
import dotenv from 'dotenv';
import { readMailTestConfiguration } from './config.ts';
import { EditorStore } from './store.ts';
import { assertMailboxState } from './mail-test.ts';
import { systemContext } from './core.ts';
import { identifier } from './validation.ts';

async function main(): Promise<void> {
  const root = path.resolve(import.meta.dirname, '../..');
  dotenv.config({ path: path.join(root, '.env.local'), quiet: true });
  dotenv.config({ path: path.join(root, '.env'), quiet: true });
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--preparation')
    throw new Error('Invalid delivery arguments.');
  const id = identifier(args[1]);
  const config = readMailTestConfiguration(process.env);
  if (config.mode !== 'prepare') throw new Error('Preparation mode required.');
  const store = await EditorStore.open(config.stateDirectory);
  const state = await store.read();
  assertMailboxState(state, config);
  if (
    !state.preparations.some(
      (preparation) => preparation.id === id && preparation.status === 'prepared',
    )
  )
    throw new Error('Preparation not ready.');
  const [{ GitCodeDeliveryWorkspace }, { GitHubVercelDelivery }, { deliverEmailRequest }] =
    await Promise.all([
      import('./code-delivery.ts'),
      import('./delivery-remote.ts'),
      import('./delivery.ts'),
    ]);
  const domain = config.policy.ownAddress.split('@')[1];
  if (!domain) throw new Error('Missing outgoing domain.');
  const result = await deliverEmailRequest(
    store,
    id,
    config.policy,
    new GitCodeDeliveryWorkspace(root, config.stateDirectory),
    new GitHubVercelDelivery(config.stateDirectory),
    { ...systemContext, messageIdDomain: domain },
  );
  console.log(JSON.stringify({ preparationId: id, phase: result }));
  if (result === 'failed') process.exitCode = 1;
}
main().catch(() => {
  console.error(
    'Entrega detenida. Revisa el modo, el intento, el estado privado y las sesiones de GitHub/Vercel. No se ha fusionado ni publicado en producción.',
  );
  process.exitCode = 1;
});
