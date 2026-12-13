import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubVercelDelivery } from '../../scripts/email-editor/delivery-remote.ts';
import {
  checksPassed,
  defaultVercelProject,
  defaultVercelTeam,
  marker,
  parseDeployment,
  parsePullRequest,
  shareUrl,
} from '../../scripts/email-editor/remote-evidence.ts';
import { previewAccessible } from '../../scripts/email-editor/preview-access.ts';
import { readPreviewCache, savePreviewCache } from '../../scripts/email-editor/preview-cache.ts';
import {
  localCommandEnvironment,
  runValidationCommand,
} from '../../scripts/email-editor/local-command.ts';
import type { EditorialPreparation } from '../../scripts/email-editor/types.ts';
import { editorialDecision } from '../fixtures/editorial-workspace.ts';

let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-remote-test-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
const preparation: EditorialPreparation = {
  id: 'test',
  requestId: 'request',
  sourceMessageId: '<mail@example.test>',
  baseSha: 'a'.repeat(40),
  snapshotDigest: 'c'.repeat(64),
  branch: 'automation/web-edit-test',
  status: 'prepared',
  decision: editorialDecision,
};
const head = 'b'.repeat(40);
function fixtures(stringResponse = false) {
  const repo = { full_name: 'ralph1985/palomares-del-campo' };
  const pr = {
    number: 42,
    html_url: 'https://github.com/ralph1985/palomares-del-campo/pull/42',
    state: 'open',
    merged: false,
    head: { ref: preparation.branch, sha: head, repo },
    base: { ref: 'main', sha: preparation.baseSha, repo },
    body: marker('test'),
  };
  const deployment = {
    id: 'dpl_test',
    projectId: defaultVercelProject,
    target: null,
    meta: {
      githubCommitSha: head,
      githubCommitRef: preparation.branch,
      githubCommitOrg: 'ralph1985',
      githubCommitRepo: 'palomares-del-campo',
    },
    url: 'palomares-test.vercel.app',
    readyState: 'READY',
    protectionBypass: {},
  };
  const checks = {
    total_count: 1,
    check_runs: [
      {
        name: 'Verify',
        head_sha: head,
        app: { slug: 'github-actions' },
        status: 'completed',
        conclusion: 'success',
      },
    ],
  };
  const state = { created: false, shared: false };
  const command = vi.fn(async (exe: string, args: string[]) => {
    let result: unknown;
    const endpoint = args[1] ?? '';
    if (exe === 'gh' && args[0] === 'pr') {
      state.created = true;
      return pr.html_url;
    }
    if (exe === 'gh') {
      if (endpoint.includes('branches/main')) result = { commit: { sha: preparation.baseSha } };
      else if (endpoint.includes('pulls?')) result = state.created ? [pr] : [];
      else if (endpoint.includes('check-runs')) result = checks;
      else result = pr;
    } else if (endpoint.includes('/v9/projects/'))
      result = {
        id: defaultVercelProject,
        accountId: defaultVercelTeam,
        link: {
          type: 'github',
          org: 'ralph1985',
          repo: 'palomares-del-campo',
          productionBranch: 'main',
        },
      };
    else if (endpoint.includes('/v6/deployments'))
      result = { deployments: [{ uid: 'dpl_test', created: 1, target: null }] };
    else if (endpoint.includes('/aliases/')) {
      state.shared = true;
      deployment.protectionBypass = {
        fixture_share_secret: { scope: 'shareable-link', expires: Date.now() + 86400000 },
      };
      result = stringResponse
        ? 'fixture_share_secret'
        : { protectionBypass: deployment.protectionBypass };
    } else result = deployment;
    return JSON.stringify(result);
  });
  const access = vi.fn(async (url: string) => url.includes('_vercel_share='));
  const remote = new GitHubVercelDelivery(temporary, {}, defaultVercelProject, defaultVercelTeam, {
    command,
    access,
  });
  return { pr, deployment, checks, state, command, access, remote };
}
describe('GitHub and Vercel delivery evidence', () => {
  it('handles the provider string response and retains access before further network calls', async () => {
    const h = fixtures(true);
    expect((await h.remote.observe(preparation, head, 42))?.previewUrl).toContain(
      '_vercel_share=fixture_share_secret',
    );
    const retained = (await fs.readdir(temporary)).find((name) =>
      name.startsWith('preview-provider-'),
    );
    expect(retained).toBeDefined();
    expect((await fs.stat(path.join(temporary, retained ?? ''))).mode & 0o077).toBe(0);
  });
  it('probes retained access after conservative cache expiry without creating another share', async () => {
    const h = fixtures();
    const origin = 'https://palomares-test.vercel.app/';
    await savePreviewCache(
      temporary,
      'dpl_test',
      origin,
      origin + '?_vercel_share=retained_fixture_secret',
      1,
    );
    expect((await h.remote.observe(preparation, head, 42))?.previewUrl).toContain(
      'retained_fixture_secret',
    );
    expect(h.state.shared).toBe(false);
    h.access.mockResolvedValue(false);
    await expect(h.remote.observe(preparation, head, 42)).rejects.toThrow('accessible');
    expect(h.state.shared).toBe(false);
  });
  it('retains a private access URL scoped to one immutable deployment, rejecting other origins', async () => {
    const origin = 'https://palomares-test.vercel.app/';
    const url = origin + '?_vercel_share=fixture_secret';
    expect(await readPreviewCache(temporary, 'dpl_test', origin)).toBeNull();
    await savePreviewCache(temporary, 'dpl_test', origin, url, Date.now() + 3600000);
    expect(await readPreviewCache(temporary, 'dpl_test', origin)).toBe(url);
    expect((await fs.stat(path.join(temporary, 'preview-access-dpl_test.json'))).mode & 0o077).toBe(
      0,
    );
    await expect(
      readPreviewCache(temporary, 'dpl_test', 'https://other.vercel.app/'),
    ).rejects.toThrow('Invalid');
    await savePreviewCache(temporary, 'dpl_test', origin, url, 1);
    expect(await readPreviewCache(temporary, 'dpl_test', origin)).toBeNull();
  });
  it('creates a PR without mail content, then reconciles it after a lost response', async () => {
    const h = fixtures();
    expect(await h.remote.pullRequest(preparation, head)).toEqual({
      number: 42,
      url: h.pr.html_url,
    });
    expect(await h.remote.pullRequest(preparation, head)).toEqual({
      number: 42,
      url: h.pr.html_url,
    });
    expect(
      h.command.mock.calls.filter(([exe, args]) => exe === 'gh' && args[0] === 'pr'),
    ).toHaveLength(1);
    const body = await fs.readFile(
      path.join(temporary, (await fs.readdir(temporary))[0] ?? ''),
      'utf8',
    );
    expect(body).toContain(marker('test'));
    expect(body).not.toContain('mail@example.test');
  });
  it('requires the exact commit, main base, Verify and client access; reuses a temporary share link', async () => {
    const h = fixtures();
    h.state.created = true;
    const observation = await h.remote.observe(preparation, head, 42);
    expect(observation?.previewUrl).toContain('_vercel_share=fixture_share_secret');
    expect(observation?.headSha).toBe(head);
    expect(h.state.shared).toBe(true);
    await h.remote.observe(preparation, head, 42);
    expect(
      h.command.mock.calls.filter(([exe, args]) => exe === 'vercel' && args.includes('PATCH')),
    ).toHaveLength(1);
  });
  it('waits for pending CI and blocks failed CI, bad deployments and inaccessible links', async () => {
    const h = fixtures();
    const check = h.checks.check_runs[0];
    if (!check) throw new Error('Fixture');
    check.status = 'in_progress';
    expect(await h.remote.observe(preparation, head, 42)).toBeNull();
    check.status = 'completed';
    check.conclusion = 'failure';
    await expect(h.remote.observe(preparation, head, 42)).rejects.toThrow('Verify failed');
    check.conclusion = 'success';
    h.deployment.readyState = 'BUILDING';
    expect(await h.remote.observe(preparation, head, 42)).toBeNull();
    h.deployment.readyState = 'ERROR';
    await expect(h.remote.observe(preparation, head, 42)).rejects.toThrow('failed');
    h.deployment.readyState = 'READY';
    h.access.mockResolvedValue(false);
    await expect(h.remote.observe(preparation, head, 42)).rejects.toThrow('accessible');
  });
  it('validates external JSON instead of trusting status labels', () => {
    const h = fixtures();
    for (const change of [
      { state: 'closed' },
      { body: '' },
      { head: { ...h.pr.head, sha: 'f'.repeat(40) } },
      { base: { ...h.pr.base, sha: 'f'.repeat(40) } },
    ])
      expect(() => parsePullRequest({ ...h.pr, ...change }, preparation, head)).toThrow();
    for (const change of [
      { target: 'production' },
      { projectId: 'prj_other' },
      { meta: { ...h.deployment.meta, githubCommitRef: 'develop' } },
      { url: '127.0.0.1' },
      { readyState: 'CANCELED' },
    ])
      expect(() =>
        parseDeployment({ ...h.deployment, ...change }, preparation, head, defaultVercelProject),
      ).toThrow();
    expect(checksPassed({ total_count: 0, check_runs: [] }, head)).toBe(false);
    expect(() => checksPassed({ total_count: 2, check_runs: [] }, head)).toThrow();
    expect(
      shareUrl(
        { key: { scope: 'shareable-link', expires: 1 } },
        'https://palomares-test.vercel.app/',
        Date.now(),
      ),
    ).toBeNull();
    expect(shareUrl(null, 'https://palomares-test.vercel.app/', Date.now())).toBeNull();
  });
});
describe('client Preview access and isolated command environment', () => {
  it('follows same-origin cookie redirects without operator authentication', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: '/', 'set-cookie': 'access=fixture; Secure; HttpOnly' },
        }),
      )
      .mockResolvedValueOnce(
        new Response('<html lang="es"><title>Palomares del Campo — Inicio</title>', {
          headers: { 'content-type': 'text/html' },
        }),
      );
    expect(
      await previewAccessible('https://palomares-test.vercel.app/?_vercel_share=fixture', request),
    ).toBe(true);
    expect(request.mock.calls[1]?.[1]?.headers).toEqual({ cookie: 'access=fixture' });
  });
  it.each([401, 403, 500])('rejects a protected/error response %s', async (status) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('login', { status }));
    expect(await previewAccessible('https://palomares-test.vercel.app/', request)).toBe(false);
  });
  it('rejects off-origin redirects, invalid hosts and successful authentication pages', async () => {
    const redirect = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(null, { status: 302, headers: { location: 'https://vercel.com/login' } }),
      );
    expect(await previewAccessible('https://palomares-test.vercel.app/', redirect)).toBe(false);
    expect(await previewAccessible('http://127.0.0.1/', redirect)).toBe(false);
    const login = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response('<title>Login</title>', { headers: { 'content-type': 'text/html' } }),
      );
    expect(await previewAccessible('https://palomares-test.vercel.app/', login)).toBe(false);
  });
  it('does not pass mail, GitHub or Vercel secrets to validation commands; keeps private logs', async () => {
    expect(
      localCommandEnvironment({
        PATH: '/bin',
        HOME: temporary,
        GH_TOKEN: 'private',
        VERCEL_TOKEN: 'private',
        WEB_EDIT_IMAP_PASSWORD: 'private',
        NODE_OPTIONS: 'private',
      }),
    ).toEqual({ CI: '1', HUSKY: '0', GIT_TERMINAL_PROMPT: '0', PATH: '/bin', HOME: temporary });
    await runValidationCommand(
      process.execPath,
      ['-e', 'console.log("fixture")'],
      '/tmp',
      temporary,
      process.env,
    );
    const logs = await fs.readdir(path.join(temporary, 'validation-logs'));
    expect(logs).toHaveLength(1);
    const location = path.join(temporary, 'validation-logs', logs[0] ?? '');
    expect(await fs.readFile(location, 'utf8')).toContain('fixture');
    expect((await fs.stat(location)).mode & 0o077).toBe(0);
    await expect(
      runValidationCommand(
        process.execPath,
        ['-e', 'process.exit(1)'],
        '/tmp',
        temporary,
        process.env,
      ),
    ).rejects.toThrow('privately');
  });
});
