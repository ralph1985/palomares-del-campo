import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { EditorState } from './types.ts';
import { parseState } from './schema.ts';

async function privateDirectory(directory: string) {
  const info = await fs.lstat(directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077 ||
    (await fs.realpath(directory)) !== directory
  )
    throw new Error('Unsafe backup directory.');
}
async function readPrivate(file: string, limit: number): Promise<Buffer> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.uid !== process.getuid?.() ||
      info.mode & 0o077 ||
      info.nlink !== 1 ||
      info.size > limit
    )
      throw new Error('Unsafe backup input.');
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
async function writePrivate(file: string, data: Buffer | string) {
  const handle = await fs.open(
    file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
/** Hourly immutable snapshots plus deduplicated originals. No environment, auth, Git or worktree copying. */
export async function backupWorkerState(
  state: EditorState,
  stateDirectory: string,
  destination: string,
  now = Date.now(),
): Promise<boolean> {
  parseState(state);
  await privateDirectory(stateDirectory);
  await privateDirectory(destination);
  const hour = new Date(now).toISOString().slice(0, 13).replace(/[-T]/g, '');
  const snapshot = path.join(destination, hour);
  await fs.mkdir(snapshot, { mode: 0o700 }).catch((e: unknown) => {
    if (!(e instanceof Error) || !('code' in e) || e.code !== 'EEXIST') throw e;
  });
  await privateDirectory(snapshot);
  const target = path.join(snapshot, 'state.json');
  try {
    const previous: unknown = JSON.parse(
      (await readPrivate(target, 32 * 1024 * 1024)).toString('utf8'),
    );
    parseState(previous);
    return false;
  } catch (e) {
    if (!(e instanceof Error) || !('code' in e) || e.code !== 'ENOENT') throw e;
  }
  const originals = path.join(destination, 'sources');
  await fs.mkdir(originals, { mode: 0o700 }).catch((e: unknown) => {
    if (!(e instanceof Error) || !('code' in e) || e.code !== 'EEXIST') throw e;
  });
  await privateDirectory(originals);
  const hashes = [
    ...new Set(
      state.requests.flatMap((r) =>
        r.messages.flatMap((m) => (m.sourceHash ? [m.sourceHash] : [])),
      ),
    ),
  ];
  if (hashes.length) await privateDirectory(path.join(stateDirectory, 'sources'));
  for (const hash of hashes) {
    const file = path.join(originals, `${hash}.eml`);
    let bytes: Buffer;
    try {
      bytes = await readPrivate(file, 25 * 1024 * 1024);
    } catch (e) {
      if (!(e instanceof Error) || !('code' in e) || e.code !== 'ENOENT') throw e;
      bytes = await readPrivate(
        path.join(stateDirectory, 'sources', `${hash}.eml`),
        25 * 1024 * 1024,
      );
      if (createHash('sha256').update(bytes).digest('hex') !== hash)
        throw new Error('Original hash mismatch.', { cause: e });
      await writePrivate(file, bytes);
    }
    if (createHash('sha256').update(bytes).digest('hex') !== hash)
      throw new Error('Backup original hash mismatch.');
  }
  const temporary = path.join(snapshot, `snapshot-${randomUUID()}.tmp`);
  await writePrivate(temporary, JSON.stringify(state));
  await fs.rename(temporary, target);
  const directory = await fs.open(
    snapshot,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
  return true;
}
