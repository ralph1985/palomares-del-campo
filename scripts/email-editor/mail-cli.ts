import path from 'node:path';
import dotenv from 'dotenv';
import { MailConfigurationError, readMailTestConfiguration } from './config.ts';
import { createTestInbox } from './imap.ts';
import { createTestSender } from './smtp.ts';
import { MailTestError, runMailTest } from './mail-test.ts';
import { EditorStore, StoreBusyError } from './store.ts';
import { MailAuthenticationTemporaryError } from './dkim.ts';

async function main(): Promise<void> {
  const root = path.resolve(import.meta.dirname, '../..');
  dotenv.config({ path: path.join(root, '.env.local'), quiet: true });
  dotenv.config({ path: path.join(root, '.env'), quiet: true });
  const args = process.argv.slice(2);
  const operation = args[0];
  if (
    args.length !== 1 ||
    !['--check-config', '--initialize', '--poll'].includes(operation ?? '')
  ) {
    throw new MailConfigurationError(
      'Uso: pnpm email-editor:mail-test --check-config|--initialize|--poll',
    );
  }
  const config = readMailTestConfiguration(process.env);
  if (operation === '--check-config') {
    console.log(
      `Configuración de prueba válida. Autenticación: ${config.authMode === 'dkim' ? 'DKIM verificado localmente al recibir' : config.authHeadersVerified ? 'cabeceras del proveedor confirmadas por configuración' : 'confianza del proveedor pendiente'}. Envíos: ${config.sendEnabled ? 'habilitados' : 'desactivados'}. Sin conexión de red.`,
    );
    return;
  }
  const store = await EditorStore.open(config.stateDirectory);
  const report = await runMailTest(
    operation === '--initialize' ? 'initialize' : 'poll',
    store,
    config,
    createTestInbox(config),
    createTestSender(config),
  );
  console.log(
    `CORREO (${config.mode}): inicializado=${report.initialized}; inspeccionados=${report.inspected}; admitidos=${report.admitted}; omitidos=${report.skipped}; enviados=${report.sent}; inciertos=${report.uncertain}. La consulta no ejecuta ediciones ni publica.`,
  );
  if (report.uncertain) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(
    error instanceof MailConfigurationError ||
      error instanceof MailTestError ||
      error instanceof MailAuthenticationTemporaryError ||
      error instanceof StoreBusyError
      ? error.message
      : 'Prueba de correo detenida. Revisa conexión, TLS, confianza del proveedor, directorio privado, cursor y bloqueos. No retires locks ni reenvíes mensajes inciertos sin reconciliarlos.',
  );
  process.exitCode = 1;
});
