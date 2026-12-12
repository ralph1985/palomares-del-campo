import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitEditorialWorkspace } from '../../scripts/email-editor/worktree.ts';
import { editorialSnapshot, prepareEditorialDraft } from '../../scripts/email-editor/editorial.ts';
import { prepareEmailRequest } from '../../scripts/email-editor/preparation.ts';
import { EditorStore } from '../../scripts/email-editor/store.ts';
import type { EditorialPreparation } from '../../scripts/email-editor/types.ts';
import { simulationPolicy } from '../../scripts/email-editor/simulation.ts';
import { editorialDecision, editorialSources } from '../fixtures/editorial-workspace.ts';
import { received, requestId, testContext } from '../fixtures/email-editor.ts';

const execute = promisify(execFile);
let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-worktree-test-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});

async function harness() {
  const repository = path.join(temporary, 'repo');
  const home = path.join(temporary, 'home');
  const state = path.join(temporary, 'state');
  await fs.mkdir(repository, { mode: 0o700 });
  await fs.mkdir(home, { mode: 0o700 });
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  const git = async (args: string[], cwd = repository) =>
    (await execute('git', ['-C', cwd, ...args], { env })).stdout.trim();
  await git(['init', '-b', 'main']);
  await git(['config', 'user.name', 'Fixture']);
  await git(['config', 'user.email', 'fixture@example.test']);
  for (const [file, text] of Object.entries(editorialSources)) {
    await fs.mkdir(path.dirname(path.join(repository, file)), { recursive: true });
    await fs.writeFile(path.join(repository, file), text);
  }
  await git(['add', 'src']);
  await git(['commit', '-m', 'test: initialize editorial fixtures']);
  const sha = await git(['rev-parse', 'HEAD']);
  const origin = path.join(temporary, 'origin.git');
  await git(['clone', '--bare', repository, origin]);
  await git(['remote', 'add', 'origin', origin]);
  await git(['switch', '-c', 'develop']);
  // A dirty integration checkout must never leak into a branch prepared from main.
  await fs.writeFile(path.join(repository, 'src/data/home.ts'), '// unrelated local development\n');
  const store = await EditorStore.open(state);
  const workspace = new GitEditorialWorkspace(repository, state, env);
  const preparation: EditorialPreparation = {
    id: 'fixture-draft',
    requestId: 'request',
    sourceMessageId: '<request@example.test>',
    baseSha: sha,
    snapshotDigest: editorialSnapshot(editorialSources).digest,
    branch: 'automation/web-edit-fixture-draft',
    status: 'planned',
    decision: editorialDecision,
  };
  const draft = prepareEditorialDraft(
    editorialSnapshot(editorialSources),
    editorialSources,
    editorialDecision,
  );
  return { repository, home, state, env, git, sha, store, workspace, preparation, draft };
}

describe('isolated editorial Git worktrees', () => {
  it('prepares from fetched main in a real branch/worktree, preserving a dirty develop checkout', async () => {
    const h = await harness();
    const base = await h.workspace.main();
    expect(base.sha).toBe(h.sha);
    expect(base.sources).toEqual(editorialSources);
    await h.workspace.apply(h.preparation, h.draft.sources);
    const tree = h.workspace.pathFor(h.preparation);
    expect(await h.git(['rev-parse', 'HEAD'], tree)).toBe(h.sha);
    expect(await h.git(['branch', '--show-current'], tree)).toBe(h.preparation.branch);
    expect(await fs.readFile(path.join(tree, 'src/data/home.ts'), 'utf8')).toContain('"Caminar"');
    expect(await fs.readFile(path.join(h.repository, 'src/data/home.ts'), 'utf8')).toBe(
      '// unrelated local development\n',
    );
    expect(await h.git(['branch', '--show-current'])).toBe('develop');
    expect(await h.git(['diff', '--name-only'], tree)).toBe('src/data/home.ts');
    await expect(fs.lstat(path.join(tree, '.env'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await h.git(['log', '--oneline'], tree)).not.toContain('web-edit');
  });
  it('reconciles an already applied draft without creating another branch or worktree', async () => {
    const h = await harness();
    await h.workspace.apply(h.preparation, h.draft.sources);
    const before = await h.git(['worktree', 'list', '--porcelain']);
    await h.workspace.apply(h.preparation, h.draft.sources);
    expect(await h.git(['worktree', 'list', '--porcelain'])).toBe(before);
  });
  it.each(['conflict', 'unrelated', 'symlink', 'committed'])(
    'preserves %s modifications and refuses to replace them',
    async (kind) => {
      const h = await harness();
      await h.workspace.apply(h.preparation, h.draft.sources);
      const tree = h.workspace.pathFor(h.preparation);
      const file = path.join(tree, 'src/data/home.ts');
      if (kind === 'conflict') await fs.writeFile(file, '// manual edit\n');
      if (kind === 'unrelated') await fs.writeFile(path.join(tree, 'manual.txt'), 'Keep me.');
      if (kind === 'symlink') {
        await fs.unlink(file);
        await fs.symlink(path.join(h.repository, 'src/data/home.ts'), file);
      }
      if (kind === 'committed') {
        await h.git(['add', 'src/data/home.ts'], tree);
        await h.git(['commit', '-m', 'test: manual commit'], tree);
      }
      await expect(h.workspace.apply(h.preparation, h.draft.sources)).rejects.toThrow();
      if (kind === 'conflict') expect(await fs.readFile(file, 'utf8')).toBe('// manual edit\n');
      if (kind === 'unrelated')
        expect(await fs.readFile(path.join(tree, 'manual.txt'), 'utf8')).toBe('Keep me.');
      expect(await fs.readFile(path.join(h.repository, 'src/data/home.ts'), 'utf8')).toBe(
        '// unrelated local development\n',
      );
    },
  );
  it('does not move a branch which is occupied in another worktree', async () => {
    const h = await harness();
    const other = path.join(temporary, 'existing-tree');
    await h.git(['worktree', 'add', '-b', h.preparation.branch, other, h.sha]);
    await expect(h.workspace.apply(h.preparation, h.draft.sources)).rejects.toThrow(
      'another worktree',
    );
    expect(await h.git(['branch', '--show-current'], other)).toBe(h.preparation.branch);
  });
  it('refuses an existing unattached branch, a wrong plan and an unsafe state directory', async () => {
    const h = await harness();
    await h.git(['branch', h.preparation.branch, h.sha]);
    await expect(h.workspace.apply(h.preparation, h.draft.sources)).rejects.toThrow(
      'already exists',
    );
    await expect(h.workspace.apply(h.preparation, editorialSources)).rejects.toThrow(
      'durable plan',
    );
    await expect(
      h.workspace.apply({ ...h.preparation, snapshotDigest: 'f'.repeat(64) }, h.draft.sources),
    ).rejects.toThrow('base changed');
    await expect(
      h.workspace.apply({ ...h.preparation, status: 'prepared' }, h.draft.sources),
    ).rejects.toThrow('durable plan');
    await fs.chmod(h.state, 0o755);
    await expect(h.workspace.main()).rejects.toThrow('private');
  });
  it('runs the complete received-message-to-worktree path against a local origin', async () => {
    const h = await harness();
    const context = testContext();
    const state = received(context);
    await h.store.transact(() => state);
    const result = await prepareEmailRequest(
      h.store,
      requestId(state),
      simulationPolicy,
      h.workspace,
      async () => editorialDecision,
      context,
    );
    expect(result.status).toBe('prepared');
    const preparation = (await h.store.read()).preparations[0];
    if (!preparation) throw new Error('Missing preparation.');
    expect(
      await fs.readFile(path.join(h.workspace.pathFor(preparation), 'src/data/home.ts'), 'utf8'),
    ).toBe(h.draft.sources['src/data/home.ts']);
    expect((await h.store.read()).requests[0]?.status).toBe('checking');
  });
  it('respects the shared cron lock before creating a worktree', async () => {
    const h = await harness();
    const lockScript = path.resolve('scripts/cron-worktree-lock.py');
    const { spawn } = await import('node:child_process');
    const holder = spawn(
      'python3',
      [lockScript, process.execPath, '-e', 'console.log("locked");setTimeout(() => {}, 15000)'],
      { env: h.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        holder.stdout.once('data', () => resolve());
        holder.once('error', reject);
      });
      await expect(h.workspace.apply(h.preparation, h.draft.sources)).rejects.toThrow(
        'Git operation',
      );
      await expect(fs.lstat(h.workspace.pathFor(h.preparation))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      if (holder.pid) process.kill(-holder.pid, 'SIGKILL');
    }
  });
});
