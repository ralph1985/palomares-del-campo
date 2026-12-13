import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testMailEnvironment, mailConfig } from '../fixtures/email-editor-mail.ts';
import { publicationHarness } from '../fixtures/email-editor-publication.ts';
import { update } from '../../scripts/email-editor/core.ts';

const execute = promisify(execFile);
let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'publish-cli-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
function run(args: string[], enabled = 'false', mode = 'prepare') {
  return execute(
    process.execPath,
    ['--import', 'tsx', 'scripts/email-editor/publish-cli.ts', ...args],
    {
      env: {
        ...process.env,
        ...testMailEnvironment,
        WEB_EDIT_MODE: mode,
        WEB_EDIT_PUBLISH_ENABLED: enabled,
        WEB_EDIT_STATE_DIR: path.join(temporary, 'state'),
      },
    },
  );
}
describe('publication command boundary', () => {
  it('checks configuration with publication disabled by default and without opening the store or network', async () => {
    expect(JSON.parse((await run(['--check-config'])).stdout)).toEqual({
      publicationEnabled: false,
      smtp: false,
    });
    expect(await fs.readdir(temporary)).toEqual([]);
  });
  it.each([
    {
      label: 'disabled publication',
      args: ['--request', 'known'],
      enabled: 'false',
      mode: 'prepare',
    },
    { label: 'test mode', args: ['--request', 'known'], enabled: 'true', mode: 'mail-test' },
    {
      label: 'unsafe identifier',
      args: ['--request', '../private'],
      enabled: 'true',
      mode: 'prepare',
    },
    { label: 'invalid switch', args: ['--request', 'known'], enabled: 'invalid', mode: 'prepare' },
  ])('rejects $label before opening state or connecting', async ({ args, enabled, mode }) => {
    await expect(run(args, enabled, mode)).rejects.toMatchObject({ code: 1 });
    expect(await fs.readdir(temporary)).toEqual([]);
  });

  it('reports an unknown request with no leaked secrets or claim that publication could not have happened', async () => {
    try {
      await run(['--request', 'unknown'], 'true');
      throw new Error('Expected failure.');
    } catch (error) {
      expect(error).toMatchObject({ code: 1 });
      if (!(error instanceof Error) || !('stderr' in error)) throw error;
      expect(error.stderr).toContain('pendiente de reconciliación');
      expect(error.stderr).not.toContain('fixture-password');
    }
    expect(await fs.readdir(path.join(temporary, 'state'))).toEqual([]);
  });
  it('recognizes a completed request without polling, mutating providers, sending or duplicating state', async () => {
    const h = await publicationHarness(temporary);
    await h.run();
    const config = mailConfig();
    await h.store.transact((s) =>
      update(s, (draft) => {
        for (const r of draft.requests)
          for (const m of r.messages) {
            m.account = config.account;
            m.sourceHash = 'a'.repeat(64);
          }
      }),
    );
    const before = await h.store.read();
    const files = await fs.readdir(path.join(temporary, 'state'));
    expect(JSON.parse((await run(['--request', h.id], 'true')).stdout)).toEqual({
      requestId: h.id,
      phase: 'complete',
      smtp: false,
    });
    expect(await h.store.read()).toEqual(before);
    expect(await fs.readdir(path.join(temporary, 'state'))).toEqual(files);
  });
});
