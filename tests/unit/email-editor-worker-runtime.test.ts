import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { beforeEach, afterEach, describe, it, expect } from 'vitest';
import {
  assertWorkerRuntime,
  assertPrivateStorageOutsideGit,
} from '../../scripts/email-editor/worker-runtime.ts';
import { testMailEnvironment } from '../fixtures/email-editor-mail.ts';
const execute = promisify(execFile);
let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-runtime-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
describe('pinned worker runtime', () => {
  it('requires the exact clean commit and repository, rejecting local or untracked changes', async () => {
    const git = async (args: string[]) =>
      (
        await execute('git', ['-C', temporary, ...args], { env: { ...process.env, HUSKY: '0' } })
      ).stdout.trim();
    await git(['init', '--quiet']);
    await git(['config', 'user.email', 'fixture@example.test']);
    await git(['config', 'user.name', 'Fixture']);
    await git(['remote', 'add', 'origin', 'https://github.com/ralph1985/palomares-del-campo.git']);
    await fs.writeFile(path.join(temporary, 'runtime.txt'), 'reviewed');
    await git(['add', 'runtime.txt']);
    await git(['commit', '--quiet', '-m', 'test: fixture']);
    const sha = await git(['rev-parse', 'HEAD']);
    await expect(assertWorkerRuntime(temporary, sha, process.env)).resolves.toBeUndefined();
    await expect(assertWorkerRuntime(temporary, undefined, process.env)).rejects.toThrow('Pinned');
    await expect(assertWorkerRuntime(temporary, 'bad', process.env)).rejects.toThrow('Pinned');
    await expect(assertWorkerRuntime(temporary, '0'.repeat(40), process.env)).rejects.toThrow(
      'changed',
    );
    await fs.writeFile(path.join(temporary, 'extra'), 'untracked');
    await expect(assertWorkerRuntime(temporary, sha, process.env)).rejects.toThrow('changed');
    await fs.rename(path.join(temporary, 'extra'), path.join(temporary, 'runtime.txt'));
    await expect(assertWorkerRuntime(temporary, sha, process.env)).rejects.toThrow('changed');
    await fs.writeFile(path.join(temporary, 'runtime.txt'), 'reviewed');
    await git(['remote', 'set-url', 'origin', 'https://github.com/other/project.git']);
    await expect(assertWorkerRuntime(temporary, sha, process.env)).rejects.toThrow('changed');
    const link = path.join(temporary, 'linked');
    await fs.symlink(temporary, link);
    await expect(assertWorkerRuntime(link, sha, process.env)).rejects.toThrow('Pinned');
  });
  it('keeps state and backups outside any Git tree and rejects indirect paths', async () => {
    await expect(assertPrivateStorageOutsideGit(temporary, process.env)).resolves.toBeUndefined();
    await expect(assertPrivateStorageOutsideGit('relative', process.env)).rejects.toThrow(
      'Invalid',
    );
    const link = path.join(temporary, 'link');
    await fs.symlink(temporary, link);
    await expect(assertPrivateStorageOutsideGit(link, process.env)).rejects.toThrow('Invalid');
    await execute('git', ['-C', temporary, 'init', '--quiet']);
    await expect(assertPrivateStorageOutsideGit(temporary, process.env)).rejects.toThrow(
      'outside Git',
    );
  });
  it('checks private configuration offline, pauses before network and refuses unpinned execution', async () => {
    const state = path.join(temporary, 'state');
    const backup = path.join(temporary, 'backup');
    await fs.mkdir(backup, { mode: 0o700 });
    const envFile = path.join(temporary, 'environment');
    await fs.writeFile(envFile, '# fixture only\n', { mode: 0o600 });
    const environment = {
      ...process.env,
      ...testMailEnvironment,
      WEB_EDIT_MODE: 'worker',
      WEB_EDIT_AUTH_MODE: 'dkim',
      WEB_EDIT_WORKER_ENABLED: 'false',
      WEB_EDIT_RUNTIME_SHA: '',
      WEB_EDIT_ENV_FILE: envFile,
      WEB_EDIT_STATE_DIR: state,
      WEB_EDIT_BACKUP_DIR: backup,
    };
    const cli = (args: string[], env = environment) =>
      execute(
        process.execPath,
        ['--import', 'tsx', 'scripts/email-editor/worker-cli.ts', ...args],
        { env, timeout: 10000 },
      );
    const result = await cli(['--check-config']);
    const parsed: unknown = JSON.parse(result.stdout);
    expect(parsed).toMatchObject({
      enabled: false,
      pinned: false,
      initialized: false,
      authorizedSenders: 2,
    });
    expect(result.stdout).not.toContain('fixture-password');
    expect(result.stdout).not.toContain('editor@example.test');
    expect(JSON.parse((await cli(['--work'])).stdout)).toEqual({ phase: 'paused' });
    await expect(
      cli(['--work'], { ...environment, WEB_EDIT_WORKER_ENABLED: 'true' }),
    ).rejects.toMatchObject({ code: 1 });
    await expect(cli(['--poll', '--work'])).rejects.toMatchObject({ code: 1 });
    await fs.chmod(envFile, 0o644);
    await expect(cli(['--check-config'])).rejects.toMatchObject({ code: 1 });
  }, 20000);
});
