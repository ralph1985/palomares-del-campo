import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { localCommandEnvironment } from './local-command.ts';
import { githubRepository } from './remote-evidence.ts';
const execute = promisify(execFile);
export async function assertWorkerRuntime(
  root: string,
  sha: string | undefined,
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  if (!sha || !/^[a-f0-9]{40}$/.test(sha) || (await fs.realpath(root)) !== root)
    throw new Error('Pinned runtime required.');
  const git = async (args: string[]) =>
    (
      await execute('git', ['-C', root, ...args], {
        env: localCommandEnvironment(environment),
        timeout: 10000,
      })
    ).stdout.trim();
  if (
    (await git(['rev-parse', 'HEAD'])) !== sha ||
    (await git(['status', '--porcelain', '--untracked-files=all'])) ||
    (await git(['remote', 'get-url', 'origin'])) !== `https://github.com/${githubRepository}.git`
  )
    throw new Error('Runtime changed; automatic work stopped.');
}
export async function assertPrivateStorageOutsideGit(
  directory: string,
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  if (!path.isAbsolute(directory) || (await fs.realpath(directory)) !== directory)
    throw new Error('Invalid private storage.');
  try {
    await execute('git', ['-C', directory, 'rev-parse', '--show-toplevel'], {
      env: localCommandEnvironment(environment),
      timeout: 10000,
    });
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 128) return;
    throw e;
  }
  throw new Error('Worker storage must stay outside Git.');
}
