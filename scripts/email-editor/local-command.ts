import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function localCommandEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { CI: '1', HUSKY: '0', GIT_TERMINAL_PROMPT: '0' };
  for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
    const value = environment[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

export async function runValidationCommand(
  executable: string,
  args: string[],
  cwd: string,
  stateDirectory: string,
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  const directory = path.join(stateDirectory, 'validation-logs');
  await fs.mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
  });
  const info = await fs.lstat(directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077
  )
    throw new Error('Unsafe log directory.');
  const log = await fs.open(path.join(directory, `${randomUUID()}.log`), 'wx', 0o600);
  try {
    const passed = await new Promise<boolean>((resolve) => {
      const child = spawn(executable, args, {
        cwd,
        env: localCommandEnvironment(environment),
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let bytes = 0;
      let failed = false;
      const stop = () => {
        failed = true;
        if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            /* Already exited. */
          }
        }
      };
      const timer = setTimeout(stop, 20 * 60 * 1000);
      const chunks: Buffer[] = [];
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 8_000_000) stop();
          else chunks.push(chunk);
        });
      child.once('error', () => {
        failed = true;
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        void log.writeFile(Buffer.concat(chunks)).then(
          () => resolve(!failed && code === 0),
          () => resolve(false),
        );
      });
    });
    await log.sync();
    if (!passed) throw new Error('Validation command failed; diagnostics retained privately.');
  } finally {
    await log.close();
  }
}
