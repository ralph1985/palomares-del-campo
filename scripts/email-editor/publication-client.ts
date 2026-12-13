import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { localCommandEnvironment } from './local-command.ts';
import { githubRepository, defaultVercelProject, defaultVercelTeam } from './remote-evidence.ts';
import { PublicationRejectedError } from './publication.ts';
import * as v from './validation.ts';

const execute = promisify(execFile);
export interface PublicationRemoteOptions {
  command?: (executable: string, args: string[]) => Promise<string>;
  access?: (url: string) => Promise<boolean>;
}
export class PublicationClient {
  readonly project = defaultVercelProject;
  readonly team = defaultVercelTeam;
  constructor(
    readonly directory: string,
    private environment: NodeJS.ProcessEnv,
    readonly options: PublicationRemoteOptions,
  ) {}
  async command(executable: string, args: string[]): Promise<string> {
    if (this.options.command) return this.options.command(executable, args);
    return (
      await execute(executable, args, {
        cwd: this.directory,
        env: localCommandEnvironment(this.environment),
        timeout: 60000,
        maxBuffer: 2_000_000,
      })
    ).stdout;
  }
  async github(endpoint: string, args: string[] = [], repository = true): Promise<unknown> {
    const raw: unknown = JSON.parse(
      await this.command('gh', [
        'api',
        repository ? `repos/${githubRepository}${endpoint ? `/${endpoint}` : ''}` : endpoint,
        ...args,
      ]),
    );
    return raw;
  }
  async vercel(endpoint: string): Promise<Record<string, unknown>> {
    const raw: unknown = JSON.parse(
      await this.command('vercel', [
        'api',
        `${endpoint}${endpoint.includes('?') ? '&' : '?'}teamId=${this.team}`,
        '--method',
        'GET',
        '--raw',
        '--non-interactive',
      ]),
    );
    return v.record(raw);
  }
  async assertProject(): Promise<void> {
    const project = await this.vercel(`/v9/projects/${this.project}`);
    const link = v.record(project.link);
    if (
      project.id !== this.project ||
      project.accountId !== this.team ||
      link.type !== 'github' ||
      `${link.org}/${link.repo}` !== githubRepository ||
      link.productionBranch !== 'main'
    )
      throw new PublicationRejectedError('Wrong production project or Git connection.');
  }
  async assertMain(sha: string): Promise<void> {
    const branch = v.record(await this.github('branches/main'));
    if (v.record(branch.commit).sha !== v.sha(sha))
      throw new PublicationRejectedError('Main differs from the reviewed or merged commit.');
  }
  async guards(): Promise<void> {
    const user = v.record(await this.github('user', [], false));
    const repo = v.record(await this.github('', [], true));
    const protection = v.record(await this.github('branches/main/protection'));
    const status = v.record(protection.required_status_checks);
    const checks = v.list(status.checks, v.record);
    if (
      user.login !== 'ralph1985' ||
      repo.full_name !== githubRepository ||
      v.record(repo.permissions).push !== true ||
      repo.allow_merge_commit !== true ||
      v.record(protection.enforce_admins).enabled !== true ||
      status.strict !== true ||
      !checks.some((c) => c.context === 'Verify' && c.app_id === 15368)
    )
      throw new PublicationRejectedError('Production merge guards are not enforced.');
  }
}
