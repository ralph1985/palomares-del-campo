import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testMailEnvironment, mailConfig } from '../fixtures/email-editor-mail.ts';
import { received, testContext } from '../fixtures/email-editor.ts';
import { EditorStore } from '../../scripts/email-editor/store.ts';
import { update } from '../../scripts/email-editor/core.ts';

const execute = promisify(execFile);
let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'prepare-cli-test-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});

const run = (args: string[], mode = 'mail-test') =>
  execute(process.execPath, ['--import', 'tsx', 'scripts/email-editor/prepare-cli.ts', ...args], {
    env: {
      ...process.env,
      ...testMailEnvironment,
      WEB_EDIT_MODE: mode,
      WEB_EDIT_STATE_DIR: path.join(temporary, 'state'),
    },
  });

describe('manual editorial preparation CLI', () => {
  it('refuses remote delivery without a prepared attempt before loading network adapters', async () => {
    await expect(
      execute(
        process.execPath,
        ['--import', 'tsx', 'scripts/email-editor/deliver-cli.ts', '--preparation', 'unknown'],
        {
          env: {
            ...process.env,
            ...testMailEnvironment,
            WEB_EDIT_MODE: 'prepare',
            WEB_EDIT_STATE_DIR: path.join(temporary, 'state'),
          },
        },
      ),
    ).rejects.toMatchObject({ code: 1 });
    expect(await fs.readdir(path.join(temporary, 'state'))).toEqual([]);
  });
  it('lists only request identifiers and statuses without model, mail or Git operations', async () => {
    const store = await EditorStore.open(path.join(temporary, 'state'));
    await store.transact(() => received(testContext()));
    const result = await run(['--list']);
    const parsed: unknown = JSON.parse(result.stdout);
    expect(parsed).toEqual({ requests: [{ id: 'fixture-1', status: 'received' }] });
    expect(result.stdout).not.toContain('editor@example.test');
    expect(await fs.readdir(path.join(temporary, 'state'))).toEqual(['state.json']);
  });
  it.each([
    { label: 'missing action', args: [], mode: 'prepare', opensState: false },
    { label: 'unsupported action', args: ['--publish'], mode: 'prepare', opensState: false },
    { label: 'test mode', args: ['--request', 'fixture-1'], mode: 'mail-test', opensState: true },
    {
      label: 'unsafe identifier',
      args: ['--request', '../private'],
      mode: 'prepare',
      opensState: true,
    },
  ])('rejects $label before any model or Git action', async ({ args, mode, opensState }) => {
    await expect(run(args, mode)).rejects.toMatchObject({ code: 1 });
    expect(await fs.readdir(temporary)).toEqual(opensState ? ['state'] : []);
    if (opensState) expect(await fs.readdir(path.join(temporary, 'state'))).toEqual([]);
  });

  it('fails with a redacted diagnostic on an unknown request in a valid mailbox state', async () => {
    const store = await EditorStore.open(path.join(temporary, 'state'));
    const config = mailConfig();
    await store.transact(() =>
      update(received(testContext()), (state) => {
        for (const request of state.requests)
          for (const message of request.messages) {
            message.account = config.account;
            message.sourceHash = 'a'.repeat(64);
          }
      }),
    );
    try {
      await run(['--request', 'unknown'], 'prepare');
      throw new Error('Expected failure.');
    } catch (error) {
      expect(error).toMatchObject({ code: 1 });
      if (!(error instanceof Error) || !('stderr' in error)) throw error;
      expect(error.stderr).toContain('No se ha publicado ni enviado correo');
      expect(error.stderr).not.toContain('fixture-password');
    }
    expect((await store.read()).preparations).toEqual([]);
  });
});
