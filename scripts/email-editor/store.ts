import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { FileHandle } from 'node:fs/promises';
import { parseState } from './schema.ts';
import { emptyState, type EditorState } from './types.ts';
import { maximumMailBytes } from './mail-types.ts';

const repositoryRoot = path.resolve(import.meta.dirname, '../..');
const maximumStateBytes = 32 * 1024 * 1024;

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

export class StoreBusyError extends Error {
  constructor() {
    super('Editor store is locked. Do not remove the lock without checking for an active writer.');
  }
}

async function assertPrivateFile(handle: FileHandle): Promise<void> {
  const info = await handle.stat();
  if (
    !info.isFile() ||
    info.uid !== process.getuid?.() ||
    info.nlink !== 1 ||
    (info.mode & 0o077) !== 0
  ) {
    throw new Error('Editor state must be a private, owned regular file.');
  }
  if (info.size > maximumStateBytes) throw new Error('Editor state exceeded the size limit.');
}

/** Local JSON store. A stale lock fails closed and needs responsible intervention. */
export class EditorStore {
  private constructor(private readonly directory: string) {}

  static async open(directory: string): Promise<EditorStore> {
    if (typeof process.getuid !== 'function' || constants.O_NOFOLLOW === undefined) {
      throw new Error('Private editor storage requires Unix ownership and no-follow support.');
    }
    const absolute = path.resolve(directory);
    const relative = path.relative(repositoryRoot, absolute);
    if (
      relative === '' ||
      (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
    ) {
      throw new Error('Editor state must stay outside the repository.');
    }
    const parent = path.dirname(absolute);
    if ((await fs.realpath(parent)) !== parent)
      throw new Error('Symlinked state ancestors are not allowed.');
    try {
      await fs.mkdir(absolute, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }
    const info = await fs.lstat(absolute);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid() ||
      (info.mode & 0o077) !== 0
    ) {
      throw new Error('Editor state directory must be private and user-owned.');
    }
    return new EditorStore(absolute);
  }

  async read(): Promise<EditorState> {
    let handle: FileHandle;
    try {
      handle = await fs.open(
        path.join(this.directory, 'state.json'),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return emptyState();
      throw error;
    }
    try {
      await assertPrivateFile(handle);
      const raw: unknown = JSON.parse(await handle.readFile('utf8'));
      return parseState(raw);
    } finally {
      await handle.close();
    }
  }

  /** Callback is synchronous: do not hold this lock over provider calls or model work. */
  async transact(change: (state: EditorState) => EditorState): Promise<EditorState> {
    return this.withLock('writer.lock', async () => {
      const state = await this.read();
      const next = parseState(change(parseState(state)));
      if (isDeepStrictEqual(next, state)) return next;
      if (next.revision <= state.revision) throw new Error('State revision must advance.');
      await this.write(next);
      return next;
    });
  }

  /** Separate lease: excludes duplicate polling/sending without holding the snapshot lock. */
  async mailSession<T>(run: () => Promise<T>): Promise<T> {
    return this.withLock('mail-session.lock', run);
  }

  /** One long-running editorial worker; mailbox polling keeps its separate lease. */
  async editingSession<T>(run: () => Promise<T>): Promise<T> {
    return this.withLock('editing-session.lock', run);
  }
  async workerSession<T>(run: () => Promise<T>): Promise<T> {
    return this.withLock('worker-session.lock', run);
  }
  async backupSession<T>(run: () => Promise<T>): Promise<T> {
    return this.withLock('backup-session.lock', run);
  }

  /** Immutable private snapshot, without credentials, before consuming a publication approval. */
  async backup(): Promise<void> {
    await this.withLock('writer.lock', async () => {
      const state = await this.read();
      const handle = await fs.open(
        path.join(this.directory, `before-publication-${randomUUID()}.json`),
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await handle.writeFile(JSON.stringify(state));
        await handle.sync();
      } finally {
        await handle.close();
      }
      const directory = await fs.open(this.directory, constants.O_RDONLY | constants.O_DIRECTORY);
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    });
  }

  async saveSource(source: Uint8Array): Promise<string> {
    if (source.byteLength > maximumMailBytes)
      throw new Error('Message source exceeds the size limit.');
    const digest = createHash('sha256').update(source).digest('hex');
    const sources = path.join(this.directory, 'sources');
    await fs.mkdir(sources, { mode: 0o700 }).catch((error: unknown) => {
      if (errorCode(error) !== 'EEXIST') throw error;
    });
    const info = await fs.lstat(sources);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o077) !== 0
    ) {
      throw new Error('Message source directory must be private and user-owned.');
    }
    const target = path.join(sources, `${digest}.eml`);
    const temporary = path.join(sources, `${randomUUID()}.tmp`);
    const handle = await fs.open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(source);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.link(temporary, target).catch((error: unknown) => {
        if (errorCode(error) !== 'EEXIST') throw error;
      });
    } finally {
      await fs.unlink(temporary);
    }
    const existing = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      await assertPrivateFile(existing);
      if (
        createHash('sha256')
          .update(await existing.readFile())
          .digest('hex') !== digest
      ) {
        throw new Error('Stored message source does not match its digest.');
      }
    } finally {
      await existing.close();
    }
    const directory = await fs.open(
      sources,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
    return digest;
  }

  private async withLock<T>(name: string, run: () => Promise<T>): Promise<T> {
    const lockPath = path.join(this.directory, name);
    let lock: FileHandle;
    try {
      lock = await fs.open(
        lockPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
    } catch (error) {
      if (errorCode(error) === 'EEXIST') throw new StoreBusyError();
      throw error;
    }
    try {
      await lock.writeFile(`${process.pid}\n`);
      await lock.sync();
      return await run();
    } finally {
      await lock.close();
      await fs.unlink(lockPath);
    }
  }

  private async write(state: EditorState): Promise<void> {
    const serialized = `${JSON.stringify(state)}\n`;
    if (Buffer.byteLength(serialized) > maximumStateBytes)
      throw new Error('Editor state exceeded the size limit.');
    const temporary = path.join(this.directory, `snapshot-${randomUUID()}.tmp`);
    const handle = await fs.open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    let renamed = false;
    try {
      await handle.writeFile(serialized);
      await handle.sync();
      await handle.close();
      await fs.rename(temporary, path.join(this.directory, 'state.json'));
      renamed = true;
      const directory = await fs.open(
        this.directory,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } finally {
      await handle.close();
      if (!renamed) await fs.unlink(temporary);
    }
  }
}
