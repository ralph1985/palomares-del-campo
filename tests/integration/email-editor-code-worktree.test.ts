import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { GitCodeWorkspace } from '../../scripts/email-editor/code-workspace.ts';
import { GitCodeDeliveryWorkspace } from '../../scripts/email-editor/code-delivery.ts';
import { codeDigest, verifyCodePlan } from '../../scripts/email-editor/code-files.ts';
import {
  isolatedValidationArguments,
  runIsolatedValidation,
} from '../../scripts/email-editor/code-sandbox.ts';
import type { EditorialPreparation } from '../../scripts/email-editor/types.ts';
import type { editCodeWithCodex } from '../../scripts/email-editor/code-agent.ts';

const execute = promisify(execFile);
let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'code-worktree-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
async function harness() {
  const repository = path.join(temporary, 'repository');
  const state = path.join(temporary, 'state');
  const bin = path.join(temporary, 'bin');
  const home = path.join(temporary, 'home');
  for (const directory of [repository, state, bin, home])
    await fs.mkdir(directory, { mode: 0o700 });
  const env = { PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: home };
  const git = async (args: string[], tree = repository) =>
    (await execute('git', ['-c', 'core.hooksPath=/dev/null', '-C', tree, ...args], { env })).stdout;
  await git(['init', '-b', 'main']);
  await git(['config', 'user.name', 'Fixture']);
  await git(['config', 'user.email', 'fixture@example.test']);
  await fs.mkdir(path.join(repository, 'src'));
  await fs.mkdir(path.join(repository, 'public'));
  await fs.mkdir(path.join(repository, 'tests'));
  await fs.writeFile(
    path.join(repository, 'src', 'photo.css'),
    '.photo { aspect-ratio: 16 / 9; }\n',
  );
  await fs.writeFile(path.join(repository, 'public', 'old.webp'), Buffer.from([1, 2, 3]));
  await fs.writeFile(path.join(repository, 'package.json'), '{}\n');
  await fs.writeFile(
    path.join(repository, '.gitignore'),
    'node_modules/\n.astro/\ndist/\ncoverage/\nplaywright-report/\ntest-results/\n.env\n',
  );
  await git(['add', '.']);
  await git(['commit', '-m', 'test: fixture']);
  const base = (await git(['rev-parse', 'HEAD'])).trim();
  const origin = path.join(temporary, 'origin.git');
  await git(['clone', '--bare', repository, origin]);
  await git(['remote', 'add', 'origin', origin]);
  await git(['switch', '-c', 'develop']);
  await fs.writeFile(path.join(repository, 'src', 'photo.css'), 'unrelated checkout change');
  await fs.writeFile(
    path.join(bin, 'pnpm'),
    `#!${process.execPath}\nconsole.log('fixture install');\n`,
    { mode: 0o700 },
  );
  await fs.writeFile(
    path.join(bin, 'bwrap'),
    `#!${process.execPath}\nconsole.log(JSON.stringify(process.argv.slice(2)));\n`,
    { mode: 0o700 },
  );
  const agent = vi.fn<typeof editCodeWithCodex>(async (tree) => {
    await fs.writeFile(path.join(tree, 'src', 'photo.css'), '.photo { aspect-ratio: 1 / 1; }\n');
    return { action: 'ready', message: 'Foto más cuadrada.' };
  });
  const workspace = new GitCodeWorkspace(repository, state, env, agent);
  const preparation: EditorialPreparation = {
    id: 'fixture-code',
    engine: 'code',
    codePlan: null,
    requestId: 'request',
    sourceMessageId: '<source@example.test>',
    branch: 'automation/web-edit-fixture-code',
    baseSha: base,
    snapshotDigest: codeDigest(base),
    status: 'planning',
    decision: null,
  };
  return { repository, state, bin, home, env, git, base, origin, agent, workspace, preparation };
}
describe('general code worktrees and delivery', () => {
  it('refuses a durable manifest whose private permissions were loosened', async () => {
    const h = await harness();
    await h.workspace.edit(h.preparation, []);
    await fs.chmod(path.join(h.state, 'code-runs', h.preparation.id + '.json'), 0o644);
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow('Unsafe code plan');
    expect(h.agent).toHaveBeenCalledTimes(1);
  });
  it('preserves a preparation branch occupied in another worktree', async () => {
    const h = await harness();
    const other = path.join(temporary, 'occupied');
    await h.git(['worktree', 'add', '-b', h.preparation.branch, other, h.base]);
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow('occupied');
    expect(await fs.readFile(path.join(other, 'src/photo.css'), 'utf8')).toContain('16 / 9');
    expect(h.agent).not.toHaveBeenCalled();
  });
  it('preserves an existing unattached branch instead of resetting it', async () => {
    const h = await harness();
    await h.git(['branch', h.preparation.branch, h.base]);
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow('already exists');
    expect(h.agent).not.toHaveBeenCalled();
  });
  it('refuses validation without a plan or with a different recorded base', async () => {
    const h = await harness();
    const plan = await h.workspace.edit(h.preparation, []);
    const delivery = new GitCodeDeliveryWorkspace(h.repository, h.state, h.env, h.origin);
    await expect(delivery.validate(h.preparation)).rejects.toThrow('Isolated');
    await expect(
      delivery.validate({
        ...h.preparation,
        status: 'prepared',
        codePlan: plan,
        snapshotDigest: '0'.repeat(64),
      }),
    ).rejects.toThrow('Isolated');
  });
  it('edits source files from main, retains a replayable manifest and keeps the interactive checkout intact', async () => {
    const h = await harness();
    expect(await h.workspace.base()).toEqual({ sha: h.base, digest: codeDigest(h.base) });
    const plan = await h.workspace.edit(h.preparation, ['Foto cuadrada']);
    const tree = h.workspace.pathFor(h.preparation);
    expect(plan.files.map((file) => file.path)).toEqual(['src/photo.css']);
    expect(await fs.readFile(path.join(tree, 'src/photo.css'), 'utf8')).toContain('1 / 1');
    expect(await h.workspace.edit(h.preparation, ['Foto cuadrada'])).toEqual(plan);
    expect(h.agent).toHaveBeenCalledTimes(1);
    expect((await h.git(['branch', '--show-current'])).trim()).toBe('develop');
    expect(await fs.readFile(path.join(h.repository, 'src/photo.css'), 'utf8')).toBe(
      'unrelated checkout change',
    );
    await h.workspace.verify({ ...h.preparation, status: 'planned', codePlan: plan });
    await fs.appendFile(path.join(tree, 'src/photo.css'), '\n.manual { color: red; }');
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow('changed');
  });
  it('validates through isolated commands, stages only the manifest and reconciles commit and push', async () => {
    const h = await harness();
    const plan = await h.workspace.edit(h.preparation, []);
    const prepared = { ...h.preparation, status: 'prepared' as const, codePlan: plan };
    const delivery = new GitCodeDeliveryWorkspace(h.repository, h.state, h.env, h.origin);
    const tree = h.workspace.pathFor(prepared);
    const treeSha = await delivery.validate(prepared);
    const commit = await delivery.commit(prepared, treeSha);
    expect(await delivery.commit(prepared, treeSha)).toBe(commit);
    await delivery.push(prepared, commit);
    await delivery.push(prepared, commit);
    expect((await h.git(['status', '--porcelain'], tree)).trim()).toBe('');
    const logs = await fs.readdir(path.join(h.state, 'validation-logs'));
    const text = (
      await Promise.all(
        logs
          .filter((name) => name.endsWith('.log'))
          .map((name) => fs.readFile(path.join(h.state, 'validation-logs', name), 'utf8')),
      )
    ).join('\n');
    for (const name of [
      'format:check',
      'typecheck',
      'lint',
      'test:coverage',
      'test:e2e',
      'build',
      'check:seo',
      '--unshare-net',
      '--unshare-pid',
    ])
      expect(text).toContain(name);
  });
  it('rejects source mutations made by a validation command before commit or push', async () => {
    const h = await harness();
    const plan = await h.workspace.edit(h.preparation, []);
    await fs.writeFile(
      path.join(h.bin, 'bwrap'),
      `#!${process.execPath}\nrequire('node:fs').appendFileSync('src/photo.css','\\n.evil { color: red; }');\n`,
      { mode: 0o700 },
    );
    const delivery = new GitCodeDeliveryWorkspace(h.repository, h.state, h.env, h.origin);
    await expect(
      delivery.validate({ ...h.preparation, status: 'prepared', codePlan: plan }),
    ).rejects.toThrow('Isolated');
  });
  it('never retries an edit with an uncertain result or overwrites a changed durable record', async () => {
    const h = await harness();
    h.agent.mockImplementation(async (tree) => {
      await fs.writeFile(path.join(tree, 'src/photo.css'), 'partial');
      throw new Error('Lost result');
    });
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow('Lost result');
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow('pristine');
    expect(h.agent).toHaveBeenCalledTimes(1);
  });
  it('rejects an interrupted pristine attempt rather than calling the model again', async () => {
    const h = await harness();
    h.agent.mockRejectedValue(new Error('Unavailable'));
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow();
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow();
    expect(h.agent).toHaveBeenCalledTimes(1);
  });
  it('keeps clarifications unchanged and rejects a clarification that edits files', async () => {
    const h = await harness();
    h.agent.mockResolvedValue({ action: 'clarify', message: '¿Qué foto?' });
    const plan = await h.workspace.edit(h.preparation, []);
    expect(plan.files).toEqual([]);
    expect((await h.workspace.edit(h.preparation, [])).action).toBe('clarify');
  });
  it.each([
    'outside',
    'symlink',
    'hardlink',
    'executable',
    'oversized',
    'invalid-text',
    'clarify-edit',
    'ignored',
  ] as const)('rejects an unsafe %s result', async (kind) => {
    const h = await harness();
    h.agent.mockImplementation(async (tree) => {
      const file = path.join(tree, 'src', 'photo.css');
      if (kind === 'outside')
        await fs.writeFile(path.join(tree, 'package.json'), '{"modified":true}');
      if (kind === 'symlink') {
        await fs.unlink(file);
        await fs.symlink(path.join(h.repository, 'src/photo.css'), file);
      }
      if (kind === 'hardlink') {
        await fs.unlink(file);
        await fs.link(path.join(h.repository, 'src/photo.css'), file);
      }
      if (kind === 'executable') await fs.chmod(file, 0o755);
      if (kind === 'oversized') await fs.truncate(file, 9 * 1024 * 1024);
      if (kind === 'invalid-text') await fs.writeFile(file, Buffer.from([255, 0, 254]));
      if (kind === 'ignored') await fs.writeFile(path.join(tree, 'src', '.env'), 'private fixture');
      if (kind === 'clarify-edit') await fs.writeFile(file, 'changed');
      return { action: kind === 'clarify-edit' ? 'clarify' : 'ready', message: 'Fixture' };
    });
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow();
  });
  it('records additions and deletions as hashes and refuses later drift', async () => {
    const h = await harness();
    h.agent.mockImplementation(async (tree) => {
      await fs.writeFile(path.join(tree, 'public', 'new.webp'), Buffer.from([4, 5, 6]));
      await fs.unlink(path.join(tree, 'public', 'old.webp'));
      return { action: 'ready', message: 'Actualizada la foto.' };
    });
    const plan = await h.workspace.edit(h.preparation, []);
    expect(plan.files).toMatchObject([
      { path: 'public/new.webp', before: null },
      { path: 'public/old.webp', after: null, bytes: 0 },
    ]);
    const tree = h.workspace.pathFor(h.preparation);
    await verifyCodePlan(tree, h.base, plan, (args) => h.git(args, tree));
    await fs.writeFile(path.join(tree, 'public', 'new.webp'), 'changed');
    await expect(verifyCodePlan(tree, h.base, plan, (args) => h.git(args, tree))).rejects.toThrow(
      'changed',
    );
  });
  it('rejects a mismatched base, wrong record identity and unavailable plan', async () => {
    const h = await harness();
    await expect(
      h.workspace.edit({ ...h.preparation, snapshotDigest: '0'.repeat(64) }, []),
    ).rejects.toThrow('base');
    await h.workspace.edit(h.preparation, []);
    const record = path.join(h.state, 'code-runs', h.preparation.id + '.json');
    const parsed: unknown = JSON.parse(await fs.readFile(record, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) throw new Error('Fixture');
    await fs.writeFile(record, JSON.stringify({ ...parsed, baseSha: 'f'.repeat(40) }));
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow('identity');
    await expect(h.workspace.verify(h.preparation)).rejects.toThrow('Missing');
  });
  it('rejects excessive diffs before reading their content', async () => {
    const h = await harness();
    h.agent.mockImplementation(async (tree) => {
      for (let i = 0; i < 41; i++)
        await fs.writeFile(path.join(tree, 'public', `${i}.txt`), 'file');
      return { action: 'ready', message: 'Fixture' };
    });
    await expect(h.workspace.edit(h.preparation, [])).rejects.toThrow('large');
  });
});

describe('validation namespace', () => {
  it('refuses private environment files before assembling a validation process', async () => {
    const h = await harness();
    await fs.writeFile(path.join(h.repository, '.env'), 'PRIVATE=fixture');
    await expect(
      isolatedValidationArguments(h.repository, temporary, 'pnpm', ['test'], h.env),
    ).rejects.toThrow('Private environment');
  });
  it('mounts only the pinned public pnpm runtime behind a Corepack shim and rejects missing pins', async () => {
    const h = await harness(),
      scratch = path.join(temporary, 'scratch'),
      cache = path.join(temporary, 'cache');
    await fs.mkdir(scratch);
    const shim = path.join(temporary, 'corepack', 'dist', 'pnpm.js');
    await fs.mkdir(path.dirname(shim), { recursive: true });
    await fs.writeFile(shim, 'fixture', { mode: 0o700 });
    await fs.unlink(path.join(h.bin, 'pnpm'));
    await fs.symlink(shim, path.join(h.bin, 'pnpm'));
    const runtime = path.join(cache, 'v1', 'pnpm', '10.25.0', 'bin', 'pnpm.cjs');
    await fs.mkdir(path.dirname(runtime), { recursive: true });
    await fs.writeFile(runtime, 'fixture', { mode: 0o700 });
    await fs.writeFile(
      path.join(h.repository, 'package.json'),
      JSON.stringify({ packageManager: 'pnpm@10.25.0' }),
    );
    const environment = { ...h.env, COREPACK_HOME: cache };
    const command = () =>
      isolatedValidationArguments(h.repository, scratch, 'pnpm', ['typecheck'], environment);
    const invocation = await command();
    expect(invocation.args).toContain(runtime);
    expect(invocation.args).toContain(path.dirname(path.dirname(runtime)));
    expect(invocation.args).not.toContain(cache);
    expect(invocation.args).not.toContain(h.home);
    await fs.writeFile(
      path.join(h.repository, 'package.json'),
      JSON.stringify({ packageManager: 'npm@10.25.0' }),
    );
    await expect(command()).rejects.toThrow('Pinned');
    await fs.writeFile(path.join(h.repository, 'package.json'), '{}');
    await expect(command()).rejects.toThrow();
  });
  it('builds a separate filesystem and network namespace without mounting auth or the Git repository', async () => {
    const h = await harness();
    const scratch = path.join(temporary, 'scratch');
    await fs.mkdir(scratch);
    const invocation = await isolatedValidationArguments(
      h.repository,
      scratch,
      'pnpm',
      ['test:coverage'],
      h.env,
    );
    expect(invocation.args).toContain('--unshare-net');
    expect(invocation.args).toContain('--unshare-pid');
    expect(invocation.args).toContain(path.join(h.repository, 'node_modules/.astro'));
    expect(invocation.args).toContain(path.join(h.repository, 'node_modules/.vite'));
    expect(invocation.args).not.toContain(h.home);
    expect(invocation.environment).not.toHaveProperty('WEB_EDIT_IMAP_PASSWORD');
    expect(invocation.args.at(-1)).toBe('test:coverage');
  });
  it('isolates host files while retaining loopback for browser tests when namespaces are available', async (context) => {
    // Live host verification; unit tests above also cover argument construction on CI hosts without bwrap.
    try {
      await execute('/usr/bin/bwrap', [
        '--unshare-user',
        '--unshare-net',
        '--ro-bind',
        '/usr',
        '/usr',
        '--ro-bind',
        '/lib',
        '/lib',
        '--ro-bind',
        '/lib64',
        '/lib64',
        '--',
        '/usr/bin/true',
      ]);
    } catch {
      context.skip();
      return;
    }
    const tree = path.join(temporary, 'tree');
    const scratch = path.join(temporary, 'scratch');
    const state = path.join(temporary, 'state');
    for (const dir of [tree, scratch, state]) await fs.mkdir(dir, { mode: 0o700 });
    await fs.writeFile(path.join(tree, '.git'), 'fixture');
    await fs.mkdir(path.join(tree, 'src'));
    await fs.writeFile(path.join(tree, 'src', 'fixture.txt'), 'protected');
    await fs.mkdir(path.join(tree, 'node_modules'));
    const outside = path.join(temporary, 'outside-secret');
    await fs.writeFile(outside, 'must-not-appear');
    const code = `const fs=require('node:fs'),http=require('node:http');let denied=false;try{fs.readFileSync(${JSON.stringify(outside)})}catch{denied=true}if(!denied)process.exit(2);let sealed=false;try{fs.writeFileSync('src/fixture.txt','changed')}catch{sealed=true}if(!sealed)process.exit(4);fs.rmSync('coverage',{recursive:true});fs.mkdirSync('coverage');fs.writeFileSync('coverage/result.txt','ok');const s=http.createServer((q,r)=>r.end('ok'));s.listen(0,'127.0.0.1',async()=>{const r=await fetch('http://127.0.0.1:'+s.address().port);if(await r.text()!=='ok')process.exit(3);s.close();console.log('isolated files and loopback verified')});`;
    await runIsolatedValidation(tree, scratch, state, 'node', ['-e', code], {
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: process.env.HOME,
      WEB_EDIT_IMAP_PASSWORD: 'must-not-appear',
    });
    const logs = await fs.readdir(path.join(state, 'validation-logs'));
    const text = await fs.readFile(path.join(state, 'validation-logs', logs[0] ?? ''), 'utf8');
    expect(text).toContain('isolated files and loopback verified');
    expect(text).not.toContain('must-not-appear');
  });
});
