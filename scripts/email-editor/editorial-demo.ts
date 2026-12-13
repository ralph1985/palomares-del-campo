import { lstat, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  editorialFiles,
  editorialSnapshot,
  prepareEditorialDraft,
  type EditorialSources,
} from './editorial.ts';
import { planEditorialChange } from './editorial-planner.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function main(): Promise<void> {
  dotenv.config({ path: path.join(root, '.env.local'), quiet: true });
  dotenv.config({ path: path.join(root, '.env'), quiet: true });
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--codex')) {
    throw new Error('Use email-editor:edit-demo [--codex].');
  }
  const read = async (file: string) => {
    const location = path.join(root, file);
    const info = await lstat(location);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 200000) {
      throw new Error('Unsafe editorial source.');
    }
    return readFile(location, 'utf8');
  };
  const sources: EditorialSources = {
    'tests/e2e/services-directory.spec.ts': await read('tests/e2e/services-directory.spec.ts'),
    'tests/unit/services.test.ts': await read('tests/unit/services.test.ts'),
    'src/components/services/ServiceCard.astro': await read(
      'src/components/services/ServiceCard.astro',
    ),
    'src/data/home.ts': await read('src/data/home.ts'),
    'src/data/services.ts': await read('src/data/services.ts'),
    'src/data/site-footer.ts': await read('src/data/site-footer.ts'),
    'src/layouts/BaseLayout.astro': await read('src/layouts/BaseLayout.astro'),
  };
  const snapshot = editorialSnapshot(sources);
  const field = snapshot.fields.find((item) => item.id === 'home.0.title');
  if (!field) throw new Error('Demo field missing.');
  const decision =
    args[0] === '--codex'
      ? await planEditorialChange(snapshot, [
          `Petición de prueba: en la portada, cambia únicamente el título de la tarjeta «${field.value}» por «Explorar el paisaje». Conserva todo lo demás.`,
        ])
      : {
          action: 'ready',
          message: 'Borrador de prueba del título de portada.',
          changes: [
            { fieldId: field.id, expectedValue: field.value, newValue: 'Explorar el paisaje' },
          ],
        };
  if (decision.action !== 'ready') {
    console.log(JSON.stringify({ action: decision.action, message: decision.message }));
    return;
  }
  const current: EditorialSources = {
    'tests/e2e/services-directory.spec.ts': await read('tests/e2e/services-directory.spec.ts'),
    'tests/unit/services.test.ts': await read('tests/unit/services.test.ts'),
    'src/components/services/ServiceCard.astro': await read(
      'src/components/services/ServiceCard.astro',
    ),
    'src/data/home.ts': await read('src/data/home.ts'),
    'src/data/services.ts': await read('src/data/services.ts'),
    'src/data/site-footer.ts': await read('src/data/site-footer.ts'),
    'src/layouts/BaseLayout.astro': await read('src/layouts/BaseLayout.astro'),
  };
  const draft = prepareEditorialDraft(snapshot, current, decision);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'palomares-editorial-draft-'));
  for (const file of editorialFiles) {
    if (!draft.changedFiles.includes(file)) continue;
    const destination = path.join(directory, file);
    await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    await writeFile(destination, draft.sources[file], { flag: 'wx', mode: 0o600 });
  }
  await writeFile(
    path.join(directory, 'decision.json'),
    JSON.stringify(
      {
        snapshotDigest: snapshot.digest,
        decision: draft.decision,
        changedFiles: draft.changedFiles,
      },
      null,
      2,
    ),
    { flag: 'wx', mode: 0o600 },
  );
  console.log(
    JSON.stringify({ action: 'draft-prepared', directory, changedFiles: draft.changedFiles }),
  );
}

main().catch(() => {
  console.error('No se pudo preparar el borrador editorial. No se ha modificado la web.');
  process.exitCode = 1;
});
