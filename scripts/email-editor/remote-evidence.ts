import * as v from './validation.ts';
import { DeliveryRejectedError } from './delivery.ts';
import type { EditorialPreparation } from './types.ts';

export const githubRepository = 'ralph1985/palomares-del-campo';
export const defaultVercelProject = 'prj_e5x3bEeUb0hmBoXI66yQFfuFvRGr';
export const defaultVercelTeam = 'team_nA7sVuDSTEdR6o3n6v4DUsEr';
export const marker = (id: string) => `<!-- palomares-email-editor:${v.identifier(id)} -->`;

export function parsePullRequest(
  input: unknown,
  preparation: EditorialPreparation,
  headSha: string,
) {
  const item = v.record(input);
  const head = v.record(item.head);
  const base = v.record(item.base);
  const number = v.integer(item.number, 1);
  const url = v.string(item.html_url);
  if (
    item.state !== 'open' ||
    item.merged === true ||
    head.ref !== preparation.branch ||
    head.sha !== headSha ||
    base.ref !== 'main' ||
    base.sha !== preparation.baseSha ||
    v.record(head.repo).full_name !== githubRepository ||
    v.record(base.repo).full_name !== githubRepository ||
    !v.string(item.body).includes(marker(preparation.id)) ||
    url !== `https://github.com/${githubRepository}/pull/${number}`
  ) {
    throw new DeliveryRejectedError('PR no longer matches the delivery.');
  }
  return { number, url };
}

export function checksPassed(input: unknown, headSha: string): boolean {
  v.sha(headSha);
  const item = v.record(input);
  const checks = v.list(item.check_runs, v.record);
  if (v.integer(item.total_count) > checks.length)
    throw new DeliveryRejectedError('Incomplete check list.');
  const verify = checks.filter(
    (check) => check.name === 'Verify' && v.record(check.app).slug === 'github-actions',
  );
  if (!verify.length) return false;
  if (verify.some((check) => check.head_sha !== headSha))
    throw new DeliveryRejectedError('CI checks belong to another commit.');
  if (verify.some((check) => check.status !== 'completed')) return false;
  if (verify.some((check) => check.conclusion !== 'success'))
    throw new DeliveryRejectedError('CI Verify failed.');
  return true;
}

export function deploymentUrl(input: unknown): string {
  const host = v.matching(input, /^[a-z0-9][a-z0-9-]*\.vercel\.app$/);
  return `https://${host}/`;
}

export function parseDeployment(
  input: unknown,
  preparation: EditorialPreparation,
  headSha: string,
  project: string,
) {
  const item = v.record(input);
  const meta = v.record(item.meta);
  const id = v.matching(item.id, /^dpl_[a-zA-Z0-9]+$/);
  if (
    item.projectId !== project ||
    item.target !== null ||
    meta.githubCommitSha !== headSha ||
    meta.githubCommitRef !== preparation.branch ||
    `${meta.githubCommitOrg}/${meta.githubCommitRepo}` !== githubRepository
  )
    throw new DeliveryRejectedError('Deployment does not match the delivery.');
  if (['ERROR', 'CANCELED', 'BLOCKED'].includes(v.string(item.readyState)))
    throw new DeliveryRejectedError('Preview deployment failed.');
  return { id, url: deploymentUrl(item.url), ready: item.readyState === 'READY' };
}

export function shareUrl(input: unknown, origin: string, now: number): string | null {
  if (input === undefined || input === null) return null;
  for (const [secret, raw] of Object.entries(v.record(input))) {
    const entry = v.record(raw);
    const rawExpiry = entry.expires ?? entry.expiresAt;
    const expires =
      typeof rawExpiry === 'string'
        ? Date.parse(rawExpiry)
        : typeof rawExpiry === 'number' && rawExpiry < 100000000000
          ? rawExpiry * 1000
          : rawExpiry;
    if (
      entry.scope !== 'shareable-link' ||
      typeof expires !== 'number' ||
      !Number.isFinite(expires) ||
      expires < now + 60 * 60 * 1000
    )
      continue;
    const token = v.matching(secret, /^[a-zA-Z0-9_-]{8,256}$/);
    const result = new URL(origin);
    result.searchParams.set('_vercel_share', token);
    return result.href;
  }
  return null;
}
