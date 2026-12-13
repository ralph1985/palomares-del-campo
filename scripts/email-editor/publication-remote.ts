import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PublicationClient, type PublicationRemoteOptions } from './publication-client.ts';
import {
  PublicationRejectedError,
  PublicationReviewOutdatedError,
  type PublicationRemote,
  type PublicationTarget,
} from './publication.ts';
import {
  assertMergeCommit,
  assertPublicationPr,
  productionDeployment,
  productionSiteUrl,
  publicSiteAccessible,
} from './publication-evidence.ts';
import { checksPassed, githubRepository, parseDeployment } from './remote-evidence.ts';
import { DeliveryRejectedError } from './delivery.ts';
import { previewAccessible } from './preview-access.ts';
import * as v from './validation.ts';

export class GitHubVercelPublication implements PublicationRemote {
  private readonly client: PublicationClient;
  constructor(
    directory: string,
    environment: NodeJS.ProcessEnv = process.env,
    options: PublicationRemoteOptions = {},
  ) {
    this.client = new PublicationClient(directory, environment, options);
  }
  private async open(target: PublicationTarget): Promise<void> {
    const c = this.client;
    const main = v.record(await c.github('branches/main'));
    if (v.record(main.commit).sha !== target.review.baseSha)
      throw new PublicationReviewOutdatedError('Main advanced since review.');
    const raw = v.record(await c.github(`pulls/${target.review.pullRequest}`));
    if (
      v.record(raw.head).sha !== target.review.headSha ||
      v.record(raw.base).sha !== target.review.baseSha
    )
      throw new PublicationReviewOutdatedError('Reviewed PR base or head moved.');
    const pr = assertPublicationPr(raw, target);
    if (
      pr.state !== 'open' ||
      pr.merged !== false ||
      pr.draft !== false ||
      v.record(pr.base).sha !== target.review.baseSha
    )
      throw new PublicationRejectedError('PR is no longer an open reviewed change.');
    if (pr.mergeable === false) throw new PublicationRejectedError('PR cannot be merged.');
    if (pr.mergeable !== true) throw new Error('Mergeability is not yet known.');
    const commit = v.record(await c.github(`git/commits/${target.review.headSha}`));
    if (commit.sha !== target.review.headSha || v.record(commit.tree).sha !== target.treeSha)
      throw new PublicationRejectedError('Head differs from the validated tree.');
  }
  async preflight(target: PublicationTarget) {
    const c = this.client;
    await c.assertProject();
    await c.guards();
    await this.open(target);
    let passed: boolean;
    try {
      passed = checksPassed(
        await c.github(`commits/${target.review.headSha}/check-runs?filter=latest&per_page=100`),
        target.review.headSha,
      );
    } catch (error) {
      if (error instanceof DeliveryRejectedError)
        throw new PublicationRejectedError('Reviewed CI evidence failed.');
      throw error;
    }
    if (!passed) return null;
    const raw = await c.vercel(
      `/v13/deployments/${v.matching(target.review.deploymentId, /^dpl_[a-zA-Z0-9]+$/)}`,
    );
    let deployment;
    try {
      deployment = parseDeployment(raw, target.preparation, target.review.headSha, c.project);
    } catch (error) {
      if (error instanceof DeliveryRejectedError)
        throw new PublicationRejectedError('Reviewed Preview differs.');
      throw error;
    }
    const url = new URL(target.review.previewUrl);
    if (raw.ownerId !== c.team || new URL(deployment.url).origin !== url.origin)
      throw new PublicationRejectedError('Reviewed Preview origin or owner differs.');
    if (
      !deployment.ready ||
      !(await (c.options.access ?? previewAccessible)(target.review.previewUrl))
    )
      return null;
    await this.open(target);
    return {
      baseSha: target.review.baseSha,
      headSha: target.review.headSha,
      pullRequest: target.review.pullRequest,
      deploymentId: deployment.id,
      previewUrl: target.review.previewUrl,
      checksPassed: true,
      previewAccessible: true,
      pullRequestOpen: true,
    };
  }
  async merge(target: PublicationTarget): Promise<void> {
    // No --admin or auto-merge. The server enforces strict main protection and expected head.
    await this.client.guards();
    await this.open(target);
    await this.client.github(`pulls/${target.review.pullRequest}/merge`, [
      '--method',
      'PUT',
      '-f',
      `sha=${target.review.headSha}`,
      '-f',
      'merge_method=merge',
    ]);
  }
  async reconcile(target: PublicationTarget): Promise<string | null> {
    const c = this.client;
    const pr = assertPublicationPr(await c.github(`pulls/${target.review.pullRequest}`), target);
    if (pr.merged !== true) {
      if (pr.state !== 'open' || v.record(pr.base).sha !== target.review.baseSha)
        throw new PublicationRejectedError('Unmerged PR was closed or changed.');
      return null;
    }
    const sha = v.sha(pr.merge_commit_sha);
    assertMergeCommit(await c.github(`git/commits/${sha}`), target, sha);
    return sha;
  }
  async production(target: PublicationTarget, mergeSha: string) {
    const c = this.client;
    await c.assertProject();
    await c.assertMain(mergeSha);
    if ((await this.reconcile(target)) !== mergeSha)
      throw new PublicationRejectedError('Merge evidence changed.');
    const listing = await c.vercel(
      `/v6/deployments?projectId=${c.project}&sha=${v.sha(mergeSha)}&branch=main&target=production&limit=20`,
    );
    const candidates = v
      .list(listing.deployments, v.record)
      .sort((a, b) => v.integer(b.created) - v.integer(a.created));
    if (!candidates.length) return null;
    const newest = candidates[0];
    if (!newest) return null;
    const id = v.matching(newest.uid, /^dpl_[a-zA-Z0-9]+$/);
    const d = productionDeployment(
      await c.vercel(`/v13/deployments/${id}`),
      mergeSha,
      c.project,
      c.team,
    );
    if (d.id !== id) throw new PublicationRejectedError('Deployment lookup differs.');
    if (!d.ready) return null;
    const alias = async () => {
      const a = await c.vercel(`/v4/aliases/${new URL(productionSiteUrl).hostname}`);
      return (
        a.alias === new URL(productionSiteUrl).hostname &&
        a.projectId === c.project &&
        v.record(a.deployment).id === id
      );
    };
    if (!(await alias())) return null;
    if (!(await (c.options.access ?? publicSiteAccessible)(productionSiteUrl))) return null;
    if (!(await alias())) return null;
    await c.assertMain(mergeSha);
    return { url: productionSiteUrl, deploymentId: id };
  }
  async backport(mergeSha: string): Promise<string> {
    const c = this.client;
    await c.assertMain(mergeSha);
    const endpoint = 'pulls?state=all&head=ralph1985%3Amain&base=develop&per_page=100';
    const find = async () => {
      const prs = v
        .list(await c.github(endpoint), v.record)
        .filter(
          (pr) =>
            v.record(pr.head).sha === mergeSha &&
            (pr.state === 'open' ||
              (pr.state === 'closed' &&
                typeof pr.merged_at === 'string' &&
                Number.isFinite(Date.parse(pr.merged_at)))),
        );
      if (prs.length > 1) throw new PublicationRejectedError('Ambiguous internal PR.');
      const pr = prs[0];
      if (!pr) return null;
      const head = v.record(pr.head);
      const base = v.record(pr.base);
      const n = v.integer(pr.number, 1);
      if (
        head.ref !== 'main' ||
        base.ref !== 'develop' ||
        v.record(head.repo).full_name !== githubRepository ||
        v.record(base.repo).full_name !== githubRepository ||
        pr.html_url !== `https://github.com/${githubRepository}/pull/${n}`
      )
        throw new PublicationRejectedError('Internal PR identity differs.');
      return v.httpsUrl(pr.html_url);
    };
    const existing = await find();
    if (existing) return existing;
    const file = path.join(c.directory, `backport-${randomUUID()}.md`);
    await fs.writeFile(
      file,
      `Bring the approved production change at ${v.sha(mergeSha)} back into develop.\n\nProduction has been verified for this commit. Review Verify and the Preview before merging this internal PR.\n`,
      { flag: 'wx', mode: 0o600 },
    );
    await c.command('gh', [
      'pr',
      'create',
      '--repo',
      githubRepository,
      '--base',
      'develop',
      '--head',
      'main',
      '--title',
      'fix(content): sync approved email edit to develop',
      '--body-file',
      file,
    ]);
    const created = await find();
    if (!created) throw new Error('Internal PR not confirmed.');
    return created;
  }
}
