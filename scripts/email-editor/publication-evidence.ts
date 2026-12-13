import { PublicationRejectedError, type PublicationTarget } from './publication.ts';
import { githubRepository, marker } from './remote-evidence.ts';
import * as v from './validation.ts';

export const productionSiteUrl = 'https://palomaresdelcampo.conquense.dev/';

export function assertPublicationPr(
  input: unknown,
  target: PublicationTarget,
): Record<string, unknown> {
  const pr = v.record(input);
  const head = v.record(pr.head);
  const base = v.record(pr.base);
  if (
    pr.number !== target.review.pullRequest ||
    head.sha !== target.review.headSha ||
    head.ref !== target.preparation.branch ||
    base.ref !== 'main' ||
    v.record(head.repo).full_name !== githubRepository ||
    v.record(base.repo).full_name !== githubRepository ||
    pr.html_url !== `https://github.com/${githubRepository}/pull/${target.review.pullRequest}` ||
    !v.string(pr.body).includes(marker(target.preparation.id))
  )
    throw new PublicationRejectedError('PR identity differs from the reviewed version.');
  return pr;
}

export function assertMergeCommit(input: unknown, target: PublicationTarget, sha: string): void {
  const commit = v.record(input);
  const parents = v.list(commit.parents, v.record);
  if (
    commit.sha !== sha ||
    v.record(commit.tree).sha !== target.treeSha ||
    parents.length !== 2 ||
    parents[0]?.sha !== target.review.baseSha ||
    parents[1]?.sha !== target.review.headSha
  )
    throw new PublicationRejectedError('Merged content differs from the approved tree or base.');
}

export function productionDeployment(input: unknown, sha: string, project: string, team: string) {
  const d = v.record(input);
  const meta = v.record(d.meta);
  const id = v.matching(d.id, /^dpl_[a-zA-Z0-9]+$/);
  if (
    d.projectId !== project ||
    d.ownerId !== team ||
    d.target !== 'production' ||
    meta.githubCommitSha !== sha ||
    meta.githubCommitRef !== 'main' ||
    `${meta.githubCommitOrg}/${meta.githubCommitRepo}` !== githubRepository
  )
    throw new PublicationRejectedError('Production deployment identity differs.');
  if (['ERROR', 'CANCELED', 'BLOCKED'].includes(v.string(d.readyState)))
    throw new PublicationRejectedError('Production deployment failed after the merge.');
  return { id, ready: d.readyState === 'READY' };
}

export async function publicSiteAccessible(
  url: string,
  request: typeof fetch = fetch,
): Promise<boolean> {
  if (url !== productionSiteUrl) return false;
  const response = await request(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { 'Cache-Control': 'no-cache' },
  });
  if (response.status !== 200 || !response.headers.get('content-type')?.includes('text/html')) {
    await response.body?.cancel();
    return false;
  }
  const reader = response.body?.getReader();
  if (!reader) return false;
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 2_000_000) return false;
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel();
  }
  const html = Buffer.concat(chunks).toString('utf8');
  return /<html\b[^>]*lang=["']es["']/i.test(html) && /<title>[^<]*Palomares del Campo/i.test(html);
}
