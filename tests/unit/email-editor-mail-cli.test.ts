import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testMailEnvironment } from '../fixtures/email-editor-mail.ts';

const execFileAsync = promisify(execFile);
let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'mail-cli-test-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});

describe('controlled mail CLI', () => {
  it('validates configuration without opening network connections or creating state', async () => {
    await execFileAsync(
      process.execPath,
      ['--import', 'tsx', 'scripts/email-editor/mail-cli.ts', '--check-config'],
      {
        env: {
          ...process.env,
          ...testMailEnvironment,
          WEB_EDIT_STATE_DIR: path.join(temporary, 'state'),
          WEB_EDIT_AUTH_HEADERS_VERIFIED: 'false',
          WEB_EDIT_SEND_ENABLED: 'false',
        },
      },
    );
    expect(await fs.readdir(temporary)).toEqual([]);
  });

  it('requires an explicit action and test mode before any connection', async () => {
    for (const args of [[], ['--publish'], ['--initialize', '--poll']]) {
      await expect(
        execFileAsync(
          process.execPath,
          ['--import', 'tsx', 'scripts/email-editor/mail-cli.ts', ...args],
          {
            env: {
              ...process.env,
              ...testMailEnvironment,
              WEB_EDIT_MODE: 'disabled',
              WEB_EDIT_STATE_DIR: path.join(temporary, 'state'),
            },
          },
        ),
      ).rejects.toMatchObject({ code: 1 });
    }
    await expect(
      execFileAsync(
        process.execPath,
        ['--import', 'tsx', 'scripts/email-editor/mail-cli.ts', '--poll'],
        {
          env: {
            ...process.env,
            ...testMailEnvironment,
            WEB_EDIT_MODE: 'disabled',
            WEB_EDIT_STATE_DIR: path.join(temporary, 'state'),
          },
        },
      ),
    ).rejects.toMatchObject({ code: 1 });
    expect(await fs.readdir(temporary)).toEqual([]);
  });

  it('refuses to poll an uninitialized mailbox before connecting', async () => {
    await expect(
      execFileAsync(
        process.execPath,
        ['--import', 'tsx', 'scripts/email-editor/mail-cli.ts', '--poll'],
        {
          env: {
            ...process.env,
            ...testMailEnvironment,
            WEB_EDIT_STATE_DIR: path.join(temporary, 'state'),
          },
        },
      ),
    ).rejects.toMatchObject({ code: 1 });
    expect(await fs.readdir(path.join(temporary, 'state'))).toEqual([]);
  });
});
