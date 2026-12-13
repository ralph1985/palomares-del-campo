import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { localCommandEnvironment } from './local-command.ts';
import { DeliveryRejectedError, type DeliveryRemote } from './delivery.ts';
import {
  checksPassed,
  defaultVercelProject,
  defaultVercelTeam,
  githubRepository,
  marker,
  parseDeployment,
  parsePullRequest,
  shareUrl,
} from './remote-evidence.ts';
import { previewAccessible } from './preview-access.ts';
import { readPreviewCache, savePreviewCache } from './preview-cache.ts';
import type { EditorialPreparation, PublicationObservation } from './types.ts';
import * as v from './validation.ts';

const execute = promisify(execFile);
export interface DeliveryRemoteOptions {
  command?: (executable: string, args: string[]) => Promise<string>;
  access?: (url: string) => Promise<boolean>;
}
export class GitHubVercelDelivery implements DeliveryRemote {
  constructor(
    private readonly stateDirectory: string,
    private readonly environment: NodeJS.ProcessEnv = process.env,
    private readonly project = defaultVercelProject,
    private readonly team = defaultVercelTeam,
    private readonly options: DeliveryRemoteOptions = {},
  ) {
    v.matching(project, /^prj_[a-zA-Z0-9]+$/);
    v.matching(team, /^team_[a-zA-Z0-9]+$/);
  }
  private async command(executable: string, args: string[]): Promise<string> {
    if (this.options.command) return this.options.command(executable, args);
    const result = await execute(executable, args, {
      cwd: this.stateDirectory,
      env: localCommandEnvironment(this.environment),
      timeout: 60000,
      maxBuffer: 2_000_000,
    });
    return result.stdout;
  }
  private async github(endpoint: string): Promise<unknown> {
    const parsed: unknown = JSON.parse(
      await this.command('gh', ['api', `repos/${githubRepository}/${endpoint}`]),
    );
    return parsed;
  }
  private async vercel(endpoint: string, method = 'GET'): Promise<unknown> {
    const parsed: unknown = JSON.parse(
      await this.command('vercel', [
        'api',
        `${endpoint}${endpoint.includes('?') ? '&' : '?'}teamId=${this.team}`,
        '--method',
        method,
        '--raw',
        '--non-interactive',
        ...(method === 'PATCH' ? ['-F', 'ttl=86400'] : []),
      ]),
    );
    return parsed;
  }
  private async assertProject(): Promise<void> {
    const project = v.record(await this.vercel(`/v9/projects/${this.project}`));
    const link = v.record(project.link);
    if (
      project.id !== this.project ||
      project.accountId !== this.team ||
      link.type !== 'github' ||
      `${link.org}/${link.repo}` !== githubRepository ||
      link.productionBranch !== 'main'
    )
      throw new DeliveryRejectedError('Wrong Vercel project or Git connection.');
  }
  private async assertMain(preparation: EditorialPreparation): Promise<void> {
    const branch = v.record(await this.github('branches/main'));
    if (v.record(branch.commit).sha !== preparation.baseSha)
      throw new DeliveryRejectedError('Main advanced since preparation.');
  }

  async pullRequest(preparation: EditorialPreparation, headSha: string) {
    await this.assertProject();
    await this.assertMain(preparation);
    const endpoint = `pulls?state=all&head=${encodeURIComponent(`ralph1985:${preparation.branch}`)}&base=main&per_page=100`;
    const existing = v.list(await this.github(endpoint), v.record);
    if (existing.length > 1) throw new DeliveryRejectedError('Ambiguous delivery PR.');
    if (existing[0]) return parsePullRequest(existing[0], preparation, headSha);
    const file = path.join(this.stateDirectory, `pull-request-${randomUUID()}.md`);
    await fs.writeFile(
      file,
      `${marker(preparation.id)}\n\nCambio editorial acotado, preparado desde main y validado localmente con formato, tipos, lint, cobertura, E2E, build y SEO.\n\nLa publicación requiere revisar la Preview y aprobar la versión por correo.\n`,
      { flag: 'wx', mode: 0o600 },
    );
    // The durable opening_pr checkpoint exists before this call; a retry first searches by branch.
    await this.command('gh', [
      'pr',
      'create',
      '--repo',
      githubRepository,
      '--base',
      'main',
      '--head',
      preparation.branch,
      '--title',
      `Edición web ${preparation.id}`,
      '--body-file',
      file,
    ]);
    const created = v.list(await this.github(endpoint), v.record);
    if (created.length !== 1 || !created[0]) throw new Error('PR creation not yet confirmed.');
    return parsePullRequest(created[0], preparation, headSha);
  }

  async observe(
    preparation: EditorialPreparation,
    headSha: string,
    number: number,
  ): Promise<PublicationObservation | null> {
    await this.assertProject();
    await this.assertMain(preparation);
    const pr = parsePullRequest(
      await this.github(`pulls/${v.integer(number, 1)}`),
      preparation,
      headSha,
    );
    if (
      !checksPassed(
        await this.github(`commits/${v.sha(headSha)}/check-runs?filter=latest&per_page=100`),
        headSha,
      )
    )
      return null;
    const listing = v.record(
      await this.vercel(
        `/v6/deployments?projectId=${this.project}&sha=${headSha}&branch=${encodeURIComponent(preparation.branch)}&limit=20`,
      ),
    );
    const candidates = v
      .list(listing.deployments, v.record)
      .filter((item) => item.target !== 'production');
    if (!candidates.length) return null;
    const newest = candidates.sort((a, b) => v.integer(b.created) - v.integer(a.created))[0];
    if (!newest) return null;
    const id = v.matching(newest.uid, /^dpl_[a-zA-Z0-9]+$/);
    let raw = v.record(await this.vercel(`/v13/deployments/${id}`));
    const deployment = parseDeployment(raw, preparation, headSha, this.project);
    if (!deployment.ready) return null;
    let url = deployment.url;
    const access = this.options.access ?? previewAccessible;
    if (!(await access(url))) {
      url =
        (await readPreviewCache(this.stateDirectory, id, deployment.url, true)) ??
        shareUrl(raw.protectionBypass, deployment.url, Date.now()) ??
        '';
      if (!url) {
        const shared = await this.vercel(`/aliases/${id}/protection-bypass`, 'PATCH');
        // Preserve the sensitive provider result before interpreting it or making further calls.
        await fs.writeFile(
          path.join(this.stateDirectory, `preview-provider-${id}-${randomUUID()}.json`),
          JSON.stringify(shared),
          { flag: 'wx', mode: 0o600 },
        );
        if (typeof shared === 'string') {
          const token = v.matching(shared, /^[a-zA-Z0-9_-]{8,256}$/);
          const target = new URL(deployment.url);
          target.searchParams.set('_vercel_share', token);
          url = target.href;
        } else {
          const body = v.record(shared);
          url = shareUrl(body.protectionBypass ?? body, deployment.url, Date.now()) ?? '';
        }
        if (url)
          await savePreviewCache(
            this.stateDirectory,
            id,
            deployment.url,
            url,
            Date.now() + 3600000,
          );
        raw = v.record(await this.vercel(`/v13/deployments/${id}`));
        parseDeployment(raw, preparation, headSha, this.project);
      }
      if (!url || !(await access(url)))
        throw new DeliveryRejectedError('Preview is not accessible to the client.');
    }
    // Revalidate after network access checks: neither main nor PR head may have moved.
    parsePullRequest(await this.github(`pulls/${number}`), preparation, headSha);
    await this.assertMain(preparation);
    if (
      !checksPassed(
        await this.github(`commits/${headSha}/check-runs?filter=latest&per_page=100`),
        headSha,
      )
    )
      return null;
    return {
      baseSha: preparation.baseSha,
      headSha,
      pullRequest: pr.number,
      deploymentId: deployment.id,
      previewUrl: url,
      checksPassed: true,
      previewAccessible: true,
      pullRequestOpen: true,
    };
  }
}
