import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import {
  editorialFiles,
  editorialSnapshot,
  prepareEditorialDraft,
  type EditorialSources,
} from './editorial.ts';
import { parsePreparation } from './preparation-schema.ts';
import type { EditorialPreparation } from './types.ts';
import type { EditorialWorkspace } from './preparation.ts';
import * as v from './validation.ts';

const execute = promisify(execFile);
const lockScript = path.resolve(import.meta.dirname, '../cron-worktree-lock.py');

export class SharedWorktreeBusyError extends Error {
  constructor() {
    super('Editorial Git operation deferred: shared worktree lock is busy.');
  }
}

async function privateDirectory(directory: string): Promise<void> {
  if ((await fs.realpath(directory)) !== directory) throw new Error('Symlinked worktree parent.');
  const info = await fs.lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
    throw new Error('Worktree parent is not private and owned.');
  }
}

async function createPrivateDirectory(directory: string): Promise<void> {
  await fs.mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
  });
  await privateDirectory(directory);
}

/** Git operations use the existing shared cron lock. No checkout/reset/cleanup of existing worktrees. */
export class GitEditorialWorkspace implements EditorialWorkspace {
  constructor(
    protected readonly repository: string,
    protected readonly stateDirectory: string,
    protected readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  pathFor(preparation: EditorialPreparation): string {
    const parsed = parsePreparation(preparation);
    return path.join(this.stateDirectory, 'worktrees', parsed.id, 'tree');
  }

  protected async git(
    args: string[],
    directory = this.repository,
    locked = false,
  ): Promise<string> {
    const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0' };
    for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
      const value = this.environment[key];
      if (value !== undefined) env[key] = value;
    }
    const gitArgs = [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-C',
      directory,
      ...args,
    ];
    try {
      const result = await execute(
        locked ? 'python3' : 'git',
        locked ? [lockScript, 'git', ...gitArgs] : gitArgs,
        {
          env,
          timeout: 60000,
          maxBuffer: 1_000_000,
          encoding: 'utf8',
        },
      );
      if (result.stdout.startsWith('Ya hay una tarea de cron en marcha;'))
        throw new SharedWorktreeBusyError();
      return result.stdout;
    } catch (error) {
      if (error instanceof SharedWorktreeBusyError) throw error;
      throw new Error('Editorial Git operation could not complete safely.', { cause: error });
    }
  }

  protected async assertRepository(): Promise<void> {
    if (
      !path.isAbsolute(this.repository) ||
      (await fs.realpath(this.repository)) !== this.repository ||
      (await this.git(['rev-parse', '--show-toplevel'])).trim() !== this.repository
    ) {
      throw new Error('Invalid configured repository.');
    }
    await privateDirectory(this.stateDirectory);
    const relative = path.relative(this.repository, this.stateDirectory);
    if (!relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
      throw new Error('Worktrees must stay outside the source repository.');
  }

  async main(): Promise<{ sha: string; sources: EditorialSources }> {
    const sha = await this.mainSha();
    return { sha, sources: await this.sourcesAt(sha) };
  }

  protected async mainSha(): Promise<string> {
    await this.assertRepository();
    await this.git(
      ['fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main'],
      this.repository,
      true,
    );
    const sha = v.sha(
      (await this.git(['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}'])).trim(),
    );
    return sha;
  }

  async sourcesAt(sha: string): Promise<EditorialSources> {
    v.sha(sha);
    const [home, services, footer, layout, serviceCard, serviceTests, serviceBrowserTests] =
      await Promise.all(editorialFiles.map((file) => this.git(['show', `${sha}:${file}`])));
    if (
      home === undefined ||
      services === undefined ||
      footer === undefined ||
      layout === undefined ||
      serviceCard === undefined ||
      serviceTests === undefined ||
      serviceBrowserTests === undefined
    )
      throw new Error('Missing editorial sources.');
    const sources = {
      'src/data/home.ts': home,
      'src/data/services.ts': services,
      'src/data/site-footer.ts': footer,
      'src/layouts/BaseLayout.astro': layout,
      'src/components/services/ServiceCard.astro': serviceCard,
      'tests/unit/services.test.ts': serviceTests,
      'tests/e2e/services-directory.spec.ts': serviceBrowserTests,
    };
    editorialSnapshot(sources);
    return sources;
  }

  async apply(raw: EditorialPreparation, intended: EditorialSources): Promise<void> {
    const preparation = parsePreparation(raw);
    if (preparation.status !== 'planned') throw new Error('Preparation has no durable plan.');
    await this.assertRepository();
    const base = await this.sourcesAt(preparation.baseSha);
    const snapshot = editorialSnapshot(base);
    if (snapshot.digest !== preparation.snapshotDigest) throw new Error('Worktree base changed.');
    const draft = prepareEditorialDraft(snapshot, base, preparation.decision);
    if (editorialFiles.some((file) => draft.sources[file] !== intended[file]))
      throw new Error('Draft differs from its durable plan.');
    const root = path.join(this.stateDirectory, 'worktrees');
    await createPrivateDirectory(root);
    await createPrivateDirectory(path.join(root, preparation.id));
    const tree = this.pathFor(preparation);
    const worktrees = (await this.git(['worktree', 'list', '--porcelain'])).trim().split('\n\n');
    const branchLine = `branch refs/heads/${preparation.branch}`;
    const occupied = worktrees.find((block) => block.split('\n').includes(branchLine));
    if (occupied && !occupied.split('\n').includes(`worktree ${tree}`))
      throw new Error('Branch occupies another worktree.');
    if (!occupied) {
      // Git itself refuses occupied paths, existing branches and concurrent additions.
      if ((await this.git(['branch', '--list', preparation.branch])).trim())
        throw new Error('Unattached preparation branch already exists.');
      await this.git(
        ['worktree', 'add', '-b', preparation.branch, tree, preparation.baseSha],
        this.repository,
        true,
      );
    }
    if (
      (await fs.realpath(tree)) !== tree ||
      (await this.git(['rev-parse', 'HEAD'], tree)).trim() !== preparation.baseSha ||
      (await this.git(['symbolic-ref', '--short', 'HEAD'], tree)).trim() !== preparation.branch
    ) {
      throw new Error('Worktree no longer matches the preparation.');
    }
    const status = await this.git(
      ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
      tree,
    );
    const entries = status.split('\0').filter(Boolean);
    if (
      entries.some(
        (entry) =>
          !entry.startsWith(' M ') || !draft.changedFiles.some((file) => file === entry.slice(3)),
      )
    ) {
      throw new Error('Worktree contains unrelated changes.');
    }
    // Preflight every file before writing any file; a partial previous application can resume.
    for (const file of editorialFiles) {
      const current = await this.readSource(tree, file);
      if (current !== base[file] && current !== intended[file])
        throw new Error('Worktree contains a conflicting edit.');
    }
    for (const file of draft.changedFiles) {
      const location = path.join(tree, file);
      const current = await this.readSource(tree, file);
      if (current === intended[file]) continue;
      if (current !== base[file]) throw new Error('Worktree changed during preparation.');
      const temporary = path.join(path.dirname(location), `.email-editor-${randomUUID()}.tmp`);
      const handle = await fs.open(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await handle.writeFile(intended[file]);
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Never replace a file whose content changed after the preflight.
      if ((await this.readSource(tree, file)) !== current)
        throw new Error('Worktree changed before replacement.');
      await fs.rename(temporary, location);
      const directory = await fs.open(
        path.dirname(location),
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
    await this.git(['diff', '--check'], tree);
  }

  protected async readSource(tree: string, file: string): Promise<string> {
    const location = path.join(tree, file);
    if ((await fs.realpath(path.dirname(location))) !== path.dirname(location))
      throw new Error('Symlinked source directory.');
    const handle = await fs.open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (
        !info.isFile() ||
        info.uid !== process.getuid?.() ||
        info.nlink !== 1 ||
        info.size > 200000
      )
        throw new Error('Unsafe worktree source.');
      return await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  }
}
