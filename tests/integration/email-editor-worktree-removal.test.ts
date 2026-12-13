import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitPublishedWorktreeCleaner } from '../../scripts/email-editor/worktree-removal.ts';
import type { EditorialPreparation } from '../../scripts/email-editor/types.ts';
import { editorialDecision } from '../fixtures/editorial-workspace.ts';
const execute = promisify(execFile);
let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'published-worktree-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
async function harness() {
  const repository = path.join(temporary, 'repo'),
    state = path.join(temporary, 'state'),
    home = path.join(temporary, 'home');
  for (const dir of [repository, state, home]) await fs.mkdir(dir, { mode: 0o700 });
  const env = { ...process.env, HOME: home, HUSKY: '0', GIT_CONFIG_NOSYSTEM: '1' };
  const git = async (args: string[], cwd = repository) =>
    (await execute('git', args, { cwd, env })).stdout.trim();
  await git(['init', '--initial-branch=develop']);
  await git(['config', 'user.name', 'Cleanup test']);
  await git(['config', 'user.email', 'cleanup@example.invalid']);
  await git(['config', 'commit.gpgsign', 'false']);
  const origin = path.join(temporary, 'origin.git');
  await git(['remote', 'add', 'origin', origin]);
  await fs.writeFile(
    path.join(repository, '.gitignore'),
    '.env*\nnode_modules/\n.astro/\ndist/\ncoverage/\ntest-results/\nplaywright-report/\nlocal-notes/\n',
  );
  await fs.writeFile(path.join(repository, 'photo.css'), '.photo { aspect-ratio: 1; }\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'Fixture']);
  const head = await git(['rev-parse', 'HEAD']);
  const preparation: EditorialPreparation = {
    id: 'fixture-cleanup',
    requestId: 'request',
    sourceMessageId: '<source@example.test>',
    branch: 'automation/web-edit-fixture-cleanup',
    baseSha: head,
    snapshotDigest: 'a'.repeat(64),
    status: 'prepared',
    decision: editorialDecision,
  };
  const parent = path.join(state, 'worktrees', preparation.id);
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  const tree = path.join(parent, 'tree');
  await git(['worktree', 'add', '-b', preparation.branch, tree, head]);
  const cleaner = new GitPublishedWorktreeCleaner(repository, state, env, origin);
  return {
    repository,
    state,
    home,
    env,
    git,
    origin,
    head,
    preparation,
    tree,
    cleaner,
    remove: () => cleaner.remove(preparation, head),
  };
}
describe('registered published worktree removal', () => {
  it('removes a clean generated worktree, retains its branch and leaves the interactive checkout intact; reconciles a completed removal', async () => {
    const h = await harness();
    for (const dir of [
      'node_modules',
      '.astro',
      'dist',
      'coverage',
      'test-results',
      'playwright-report',
    ]) {
      await fs.mkdir(path.join(h.tree, dir));
      await fs.writeFile(path.join(h.tree, dir, 'generated.txt'), 'generated');
    }
    await fs.writeFile(path.join(h.repository, 'user-notes.txt'), 'keep');
    await h.remove();
    await expect(fs.lstat(h.tree)).rejects.toThrow();
    expect(await h.git(['branch', '--list', h.preparation.branch])).toContain(h.preparation.branch);
    expect(await h.git(['branch', '--show-current'])).toBe('develop');
    expect(await fs.readFile(path.join(h.repository, 'user-notes.txt'), 'utf8')).toBe('keep');
    await expect(h.remove()).resolves.toBeUndefined();
  });
  it.each(['tracked', 'untracked', 'environment', 'ignored'])(
    'retains %s user files',
    async (kind) => {
      const h = await harness();
      let file = path.join(h.tree, 'photo.css');
      if (kind === 'untracked') file = path.join(h.tree, 'notes.txt');
      if (kind === 'environment') file = path.join(h.tree, '.env');
      if (kind === 'ignored') {
        await fs.mkdir(path.join(h.tree, 'local-notes'));
        file = path.join(h.tree, 'local-notes', 'notes.txt');
      }
      await fs.writeFile(file, 'keep');
      await expect(h.remove()).rejects.toThrow();
      expect(await fs.readFile(file, 'utf8')).toBe('keep');
    },
  );
  it('retains locked worktrees', async () => {
    const h = await harness();
    await h.git(['worktree', 'lock', h.tree]);
    await expect(h.remove()).rejects.toThrow('record');
    expect((await fs.stat(h.tree)).isDirectory()).toBe(true);
  });
  it('retains a new commit instead of deleting it', async () => {
    const h = await harness();
    await h.git(['commit', '--allow-empty', '-m', 'User commit'], h.tree);
    await expect(h.remove()).rejects.toThrow('record');
    expect((await fs.stat(h.tree)).isDirectory()).toBe(true);
  });
  it('retains a branch moved to a different worktree path', async () => {
    const h = await harness();
    const other = path.join(h.state, 'moved');
    await h.git(['worktree', 'move', h.tree, other]);
    await expect(h.remove()).rejects.toThrow('another');
    expect((await fs.stat(other)).isDirectory()).toBe(true);
  });
  it.each(['symlink', 'missing'])(
    'refuses a %s path without pruning Git metadata',
    async (kind) => {
      const h = await harness();
      const kept = h.tree + '-kept';
      await fs.rename(h.tree, kept);
      if (kind === 'symlink') await fs.symlink(kept, h.tree);
      await expect(h.remove()).rejects.toThrow('record');
      expect((await fs.stat(kept)).isDirectory()).toBe(true);
      expect(await h.git(['worktree', 'list', '--porcelain'])).toContain(h.tree);
    },
  );
  it('refuses an unregistered replacement directory', async () => {
    const h = await harness();
    await h.remove();
    await fs.mkdir(h.tree);
    await fs.writeFile(path.join(h.tree, 'notes.txt'), 'keep');
    await expect(h.remove()).rejects.toThrow('record');
    expect(await fs.readFile(path.join(h.tree, 'notes.txt'), 'utf8')).toBe('keep');
  });
  it('refuses a .git pointer replaced with a separate repository having the same branch, head and remote', async () => {
    const h = await harness();
    const other = path.join(h.state, 'clone');
    await h.git(['clone', h.repository, other]);
    await h.git(['branch', '-m', h.preparation.branch], other);
    await h.git(['remote', 'set-url', 'origin', h.origin], other);
    await fs.writeFile(path.join(h.tree, '.git'), 'gitdir: ' + path.join(other, '.git') + '\n');
    await expect(h.remove()).rejects.toThrow('changes');
    expect((await fs.stat(h.tree)).isDirectory()).toBe(true);
  });
});
