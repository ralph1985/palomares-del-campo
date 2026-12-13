import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubVercelPublication } from '../../scripts/email-editor/publication-remote.ts';
import {
  defaultVercelProject as project,
  defaultVercelTeam as team,
  githubRepository,
  marker,
} from '../../scripts/email-editor/remote-evidence.ts';
import {
  productionSiteUrl,
  publicSiteAccessible,
} from '../../scripts/email-editor/publication-evidence.ts';
import { publicationHarness, mergeSha } from '../fixtures/email-editor-publication.ts';

let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'publication-remote-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
async function fixtures() {
  const { target } = await publicationHarness(temporary);
  target.review.deploymentId = 'dpl_preview';
  target.review.previewUrl = 'https://palomares-preview.vercel.app/';
  const treeSha = target.treeSha;
  const repo = { full_name: githubRepository };
  const state = {
    main: target.review.baseSha,
    internal: false,
    loseMerge: false,
    loseBackport: false,
  };
  const pr = {
    number: target.review.pullRequest,
    html_url: `https://github.com/${githubRepository}/pull/${target.review.pullRequest}`,
    head: { sha: target.review.headSha, ref: target.preparation.branch, repo },
    base: { sha: target.review.baseSha, ref: 'main', repo },
    body: marker(target.preparation.id),
    state: 'open',
    merged: false,
    draft: false,
    mergeable: true,
    merge_commit_sha: mergeSha,
  };
  const protection = {
    required_status_checks: { strict: true, checks: [{ context: 'Verify', app_id: 15368 }] },
    enforce_admins: { enabled: true },
  };
  const permissions = { push: true };
  const user = { login: 'ralph1985' };
  const link = {
    type: 'github',
    org: 'ralph1985',
    repo: 'palomares-del-campo',
    productionBranch: 'main',
  };
  const meta = {
    githubCommitSha: mergeSha,
    githubCommitRef: 'main',
    githubCommitOrg: 'ralph1985',
    githubCommitRepo: 'palomares-del-campo',
  };
  const production = {
    id: 'dpl_prod',
    projectId: project,
    ownerId: team,
    target: 'production',
    meta,
    url: 'palomares-prod.vercel.app',
    readyState: 'READY',
  };
  const preview = {
    ...production,
    id: target.review.deploymentId,
    target: null,
    meta: {
      ...meta,
      githubCommitSha: target.review.headSha,
      githubCommitRef: target.preparation.branch,
    },
    url: new URL(target.review.previewUrl).hostname,
  };
  const checks = {
    total_count: 1,
    check_runs: [
      {
        name: 'Verify',
        head_sha: target.review.headSha,
        app: { slug: 'github-actions' },
        status: 'completed',
        conclusion: 'success',
      },
    ],
  };
  const mergedCommit = {
    sha: mergeSha,
    tree: { sha: target.treeSha },
    parents: [{ sha: target.review.baseSha }, { sha: target.review.headSha }],
  };
  const alias = {
    alias: new URL(productionSiteUrl).hostname,
    projectId: project,
    deployment: { id: production.id },
  };
  const internal: {
    number: number;
    html_url: string;
    state: string;
    merged_at: string | null;
    head: typeof pr.head;
    base: typeof pr.base;
  } = {
    number: 43,
    html_url: `https://github.com/${githubRepository}/pull/43`,
    state: 'open',
    merged_at: null,
    head: { sha: mergeSha, ref: 'main', repo },
    base: { sha: 'e'.repeat(40), ref: 'develop', repo },
  };
  const command = vi.fn(async (exe: string, args: string[]) => {
    const endpoint = args[1] ?? '';
    let raw: unknown;
    if (exe === 'gh') {
      if (args[0] === 'pr') {
        state.internal = true;
        if (state.loseBackport) throw new Error('lost response');
        return internal.html_url;
      }
      if (endpoint === 'user') raw = user;
      else if (endpoint === `repos/${githubRepository}`)
        raw = { full_name: githubRepository, permissions, allow_merge_commit: true };
      else if (endpoint.endsWith('branches/main/protection')) raw = protection;
      else if (endpoint.endsWith('branches/main')) raw = { commit: { sha: state.main } };
      else if (endpoint.includes('/check-runs')) raw = checks;
      else if (endpoint.endsWith('/merge')) {
        pr.state = 'closed';
        pr.merged = true;
        state.main = mergeSha;
        if (state.loseMerge) throw new Error('lost response');
        raw = { merged: true, sha: mergeSha };
      } else if (endpoint.includes('git/commits/'))
        raw = endpoint.endsWith(mergeSha)
          ? mergedCommit
          : { sha: target.review.headSha, tree: { sha: treeSha } };
      else if (endpoint.includes('pulls?')) raw = state.internal ? [internal] : [];
      else raw = pr;
    } else if (endpoint.includes('/v9/projects/')) raw = { id: project, accountId: team, link };
    else if (endpoint.includes('/v6/deployments?'))
      raw = { deployments: [{ uid: production.id, created: 1, target: 'production' }] };
    else if (endpoint.includes('/v4/aliases/')) raw = alias;
    else raw = endpoint.includes(preview.id) ? preview : production;
    return JSON.stringify(raw);
  });
  const access = vi.fn(async () => true);
  const remote = new GitHubVercelPublication(temporary, {}, { command, access });
  return {
    target,
    internal,
    state,
    pr,
    protection,
    permissions,
    user,
    link,
    production,
    preview,
    checks,
    mergedCommit,
    alias,
    command,
    access,
    remote,
  };
}
describe('guarded GitHub merge and Vercel production evidence', () => {
  it('recognizes a previously merged internal PR using the REST list merged_at field', async () => {
    const h = await fixtures();
    await h.remote.merge(h.target);
    h.state.internal = true;
    h.internal.state = 'closed';
    h.internal.merged_at = '2026-12-13T08:00:00Z';
    expect(await h.remote.backport(mergeSha)).toBe(h.internal.html_url);
    expect(h.command.mock.calls.some(([, args]) => args[0] === 'pr')).toBe(false);
  });
  it('checks the exact reviewed Preview, guards main and merges using its expected head without administrative bypass', async () => {
    const h = await fixtures();
    expect(await h.remote.preflight(h.target)).toMatchObject({
      headSha: h.target.review.headSha,
      previewUrl: h.target.review.previewUrl,
    });
    await h.remote.merge(h.target);
    expect(await h.remote.reconcile(h.target)).toBe(mergeSha);
    expect(await h.remote.production(h.target, mergeSha)).toEqual({
      url: productionSiteUrl,
      deploymentId: 'dpl_prod',
    });
    const merge = h.command.mock.calls.find(([, args]) => args[1]?.endsWith('/merge'));
    expect(merge?.[1]).toContain(`sha=${h.target.review.headSha}`);
    expect(merge?.[1]).toContain('merge_method=merge');
    expect(JSON.stringify(h.command.mock.calls)).not.toContain('--admin');
    expect(
      h.command.mock.calls
        .filter(([exe]) => exe === 'vercel')
        .every(([, args]) => args.includes('GET')),
    ).toBe(true);
  });
  it.each([
    'base',
    'head',
    'tree',
    'strict',
    'admin',
    'check-app',
    'account',
    'permissions',
    'project',
    'preview-owner',
    'preview-sha',
    'draft',
  ] as const)('rejects mismatched %s before attempting a merge', async (kind) => {
    const h = await fixtures();
    if (kind === 'base') h.state.main = 'f'.repeat(40);
    if (kind === 'head') h.pr.head.sha = 'f'.repeat(40);
    if (kind === 'tree') h.target.treeSha = 'f'.repeat(40);
    if (kind === 'strict') h.protection.required_status_checks.strict = false;
    if (kind === 'admin') h.protection.enforce_admins.enabled = false;
    if (kind === 'check-app') {
      const check = h.protection.required_status_checks.checks[0];
      if (check) check.app_id = 1;
    }
    if (kind === 'account') h.user.login = 'other';
    if (kind === 'permissions') h.permissions.push = false;
    if (kind === 'project') h.link.repo = 'other';
    if (kind === 'preview-owner') h.preview.ownerId = 'team_other';
    if (kind === 'preview-sha') h.preview.meta.githubCommitSha = 'f'.repeat(40);
    if (kind === 'draft') h.pr.draft = true;
    await expect(h.remote.preflight(h.target)).rejects.toThrow();
    expect(h.command.mock.calls.some(([, args]) => args.includes('PUT'))).toBe(false);
  });
  it('waits for Verify and client access; does not create a replacement private link to bypass approval', async () => {
    const h = await fixtures();
    const check = h.checks.check_runs[0];
    if (!check) throw new Error();
    check.status = 'in_progress';
    expect(await h.remote.preflight(h.target)).toBeNull();
    check.status = 'completed';
    h.access.mockResolvedValue(false);
    expect(await h.remote.preflight(h.target)).toBeNull();
    expect(h.command.mock.calls.some(([, args]) => args.includes('PATCH'))).toBe(false);
  });
  it('reconciles an accepted merge whose response was lost without sending another PUT', async () => {
    const h = await fixtures();
    h.state.loseMerge = true;
    await expect(h.remote.merge(h.target)).rejects.toThrow();
    expect(await h.remote.reconcile(h.target)).toBe(mergeSha);
    expect(h.command.mock.calls.filter(([, args]) => args.includes('PUT'))).toHaveLength(1);
  });
  it.each(['parent', 'tree', 'sha'] as const)(
    'rejects an integrated commit with mismatched %s',
    async (kind) => {
      const h = await fixtures();
      await h.remote.merge(h.target);
      if (kind === 'parent') {
        const p = h.mergedCommit.parents[0];
        if (p) p.sha = 'f'.repeat(40);
      }
      if (kind === 'tree') h.mergedCommit.tree.sha = 'f'.repeat(40);
      if (kind === 'sha') h.mergedCommit.sha = 'f'.repeat(40);
      await expect(h.remote.reconcile(h.target)).rejects.toThrow();
    },
  );
  it.each(['sha', 'owner', 'environment', 'failed', 'superseded'] as const)(
    'does not confirm %s production evidence',
    async (kind) => {
      const h = await fixtures();
      await h.remote.merge(h.target);
      if (kind === 'sha') h.production.meta.githubCommitSha = 'f'.repeat(40);
      if (kind === 'owner') h.production.ownerId = 'team_other';
      if (kind === 'environment') h.production.target = 'preview';
      if (kind === 'failed') h.production.readyState = 'ERROR';
      if (kind === 'superseded') h.state.main = 'f'.repeat(40);
      await expect(h.remote.production(h.target, mergeSha)).rejects.toThrow();
    },
  );
  it('waits until the public alias points at the exact deployment and rechecks it after HTTP access', async () => {
    const h = await fixtures();
    await h.remote.merge(h.target);
    h.alias.deployment.id = 'dpl_old';
    expect(await h.remote.production(h.target, mergeSha)).toBeNull();
    h.alias.deployment.id = 'dpl_prod';
    h.access.mockImplementationOnce(async () => {
      h.alias.deployment.id = 'dpl_other';
      return true;
    });
    expect(await h.remote.production(h.target, mergeSha)).toBeNull();
  });
  it('creates or recovers an internal PR without merging it or duplicating a lost create response', async () => {
    const h = await fixtures();
    await h.remote.merge(h.target);
    h.state.loseBackport = true;
    await expect(h.remote.backport(mergeSha)).rejects.toThrow();
    expect(await h.remote.backport(mergeSha)).toBe(
      `https://github.com/${githubRepository}/pull/43`,
    );
    expect(
      h.command.mock.calls.filter(([exe, args]) => exe === 'gh' && args[0] === 'pr'),
    ).toHaveLength(1);
  });
  it('probes only the pinned public HTTPS page, without cookies, credentials or off-origin redirects', async () => {
    const request = vi.fn<typeof fetch>(
      async () =>
        new Response('<html lang="es"><title>Palomares del Campo</title></html>', {
          headers: { 'content-type': 'text/html' },
        }),
    );
    expect(await publicSiteAccessible(productionSiteUrl, request)).toBe(true);
    expect(request.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
    expect(request.mock.calls[0]?.[1]?.headers).toEqual({ 'Cache-Control': 'no-cache' });
    expect(await publicSiteAccessible('https://other.example/', request)).toBe(false);
    request.mockImplementationOnce(async () => new Response('private', { status: 401 }));
    expect(await publicSiteAccessible(productionSiteUrl, request)).toBe(false);
  });
});
