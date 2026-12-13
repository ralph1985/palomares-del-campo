import { EditorStore } from './store.ts';
import { runSimulation } from './simulation.ts';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const directory = args[1];
  if (args.length !== 2 || args[0] !== '--state-dir' || !directory) {
    throw new Error('Usage: pnpm email-editor:simulate --state-dir /absolute/private/directory');
  }
  const store = await EditorStore.open(directory);
  const state = await store.transact(runSimulation);
  console.log(
    `SIMULACIÓN LOCAL: ${state.requests.length} solicitud; ${state.receipts.length} entradas; ${state.outbox.length} respuestas pendientes. Sin envíos ni cambios remotos.`,
  );
}

main().catch(() => {
  console.error(
    'La simulación no pudo completarse. Comprueba los argumentos, el directorio privado y su bloqueo. No se han ejecutado operaciones remotas.',
  );
  process.exitCode = 1;
});
