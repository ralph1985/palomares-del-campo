import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { record, string } from './validation.ts';
import { localCommandEnvironment, runValidationCommand } from './local-command.ts';

export async function executable(name: string, environment: NodeJS.ProcessEnv): Promise<string> {
  for (const directory of (environment.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.resolve(directory, name);
    try {
      await fs.access(candidate, constants.X_OK);
      const actual = await fs.realpath(candidate);
      if ((await fs.stat(actual)).isFile()) return actual;
    } catch {
      /* Try the next PATH entry. */
    }
  }
  throw new Error('Required code sandbox executable is unavailable.');
}
type TomlValue = string | boolean | { [key: string]: TomlValue };
function inline(value: TomlValue): string {
  return typeof value === 'object'
    ? `{${Object.entries(value)
        .map(([key, item]) => `${JSON.stringify(key)}=${inline(item)}`)
        .join(',')}}`
    : JSON.stringify(value);
}

/** No legacy --sandbox flag: it would replace this deny-by-default permission profile. */
export function codePermissionArguments(tree: string, temporary: string, codex: string): string[] {
  const filesystem: Record<string, TomlValue> = {
    ':root': 'deny',
    ':minimal': 'read',
    ':slash_tmp': 'deny',
    [path.dirname(codex)]: 'read',
    [process.execPath]: 'read',
    [temporary]: 'write',
    [tree]: {
      '.': 'read',
      src: 'write',
      public: 'write',
      tests: 'write',
      '.git': 'read',
      '.env': 'deny',
      '.env.local': 'deny',
      '.codex': 'deny',
      '.agents': 'deny',
      '.aws': 'deny',
    },
  };
  return [
    '-c',
    'default_permissions="web_edit"',
    '-c',
    `permissions.web_edit.filesystem=${inline(filesystem)}`,
    '-c',
    'permissions.web_edit.network.enabled=false',
    '-c',
    'features.network_proxy=false',
  ];
}

/** Fresh filesystem and PID/network namespaces: website code and tests never inherit host credentials. */
export async function isolatedValidationArguments(
  tree: string,
  temporary: string,
  command: string,
  args: string[],
  environment: NodeJS.ProcessEnv,
): Promise<{ executable: string; args: string[]; environment: NodeJS.ProcessEnv }> {
  if (
    (await fs.readdir(tree)).some(
      (name) => /^\.env(?:\.|$)/.test(name) && !name.endsWith('.example'),
    )
  )
    throw new Error('Private environment files cannot enter code validation.');
  let binary = await executable(command, environment);
  if (command === 'pnpm' && path.basename(binary) === 'pnpm.js' && binary.includes('/corepack/')) {
    // Resolve the public, pinned package-manager runtime rather than mounting a user's cache/home.
    const metadata: unknown = JSON.parse(
      await fs.readFile(path.join(tree, 'package.json'), 'utf8'),
    );
    const version = /^pnpm@(\d+\.\d+\.\d+)(?:\+sha\d+\.[a-f0-9]+)?$/.exec(
      string(record(metadata).packageManager),
    )?.[1];
    if (!version) throw new Error('Pinned package manager required.');
    const cache =
      environment.COREPACK_HOME ?? path.join(os.homedir(), '.cache', 'node', 'corepack');
    binary = await fs.realpath(path.join(cache, 'v1', 'pnpm', version, 'bin', 'pnpm.cjs'));
  }
  const bwrap = await executable('bwrap', environment);
  const result = [
    '--unshare-user',
    '--unshare-pid',
    '--unshare-net',
    '--unshare-ipc',
    '--unshare-uts',
    '--die-with-parent',
    '--new-session',
  ];
  const mount = async (source: string, destination = source, writable = false) => {
    try {
      await fs.stat(source);
    } catch {
      return;
    }
    result.push(writable ? '--bind' : '--ro-bind', source, destination);
  };
  for (const directory of [
    '/usr',
    '/bin',
    '/lib',
    '/lib64',
    '/etc/ssl',
    '/etc/fonts',
    '/etc/ld.so.cache',
    '/etc/hosts',
  ])
    await mount(directory);
  result.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp');
  await mount(process.execPath);
  // pnpm is a Node package; mount its public runtime, never the user's home or package-manager auth.
  await mount(path.basename(binary) === 'pnpm.cjs' ? path.dirname(path.dirname(binary)) : binary);
  await mount(path.join(os.homedir(), '.cache', 'ms-playwright'));
  const outputs = ['.astro', 'dist', 'coverage', 'test-results', 'playwright-report'];
  // Tools remove and recreate output roots. Seal every input, keeping their parent writable.
  await mount(tree, tree, true);
  for (const name of await fs.readdir(tree)) {
    if (name === '.git' || outputs.includes(name)) continue;
    const input = path.join(tree, name);
    if ((await fs.realpath(input)) !== input) throw new Error('Unsafe validation input.');
    await mount(input);
  }
  for (const name of outputs) {
    const directory = path.join(tree, name);
    await fs.mkdir(directory, { recursive: true });
    if ((await fs.realpath(directory)) !== directory) throw new Error('Unsafe validation output.');
  }
  for (const name of ['node_modules/.vite', 'node_modules/.vite-temp', 'node_modules/.astro']) {
    const directory = path.join(tree, name);
    await fs.mkdir(directory, { recursive: true });
    if ((await fs.realpath(directory)) !== directory) throw new Error('Unsafe validation output.');
    await mount(directory, directory, true);
  }
  await mount(temporary, temporary, true);
  // The common Git directory and .env remain outside the mounted filesystem.
  const gitPath = path.join(tree, '.git');
  const gitInfo = await fs.lstat(gitPath).catch((e: unknown) => {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return null;
    throw e;
  });
  if (gitInfo?.isDirectory()) result.push('--tmpfs', gitPath, '--remount-ro', gitPath);
  else if (gitInfo) await mount('/dev/null', gitPath);
  if (command === 'pnpm')
    result.push(
      '--tmpfs',
      '/run',
      '--dir',
      '/run/palomares-tools',
      '--symlink',
      binary,
      '/run/palomares-tools/pnpm',
      '--remount-ro',
      '/run',
    );
  result.push(
    '--setenv',
    'PLAYWRIGHT_BROWSERS_PATH',
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    '--setenv',
    'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD',
    '1',
    '--chdir',
    tree,
    '--',
    binary,
    ...args,
  );
  const env = localCommandEnvironment(environment);
  env.PATH = `/run/palomares-tools:${path.dirname(process.execPath)}:/usr/bin:/bin`;
  env.TMPDIR = temporary;
  env.PLAYWRIGHT_BROWSERS_PATH = path.join(os.homedir(), '.cache', 'ms-playwright');
  env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1';
  return { executable: bwrap, args: result, environment: env };
}

export async function runIsolatedValidation(
  tree: string,
  temporary: string,
  stateDirectory: string,
  command: string,
  args: string[],
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  const invocation = await isolatedValidationArguments(tree, temporary, command, args, environment);
  await runValidationCommand(
    invocation.executable,
    invocation.args,
    tree,
    stateDirectory,
    invocation.environment,
  );
}
