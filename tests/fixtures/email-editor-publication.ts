import path from 'node:path';
import { vi } from 'vitest';
import { EditorStore } from '../../scripts/email-editor/store.ts';
import { prepareEmailRequest } from '../../scripts/email-editor/preparation.ts';
import { deliverEmailRequest } from '../../scripts/email-editor/delivery.ts';
import {
  publishEmailRequest,
  type PublicationRemote,
  type PublicationTarget,
} from '../../scripts/email-editor/publication.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import { simulationPolicy, simulationPreview } from '../../scripts/email-editor/simulation.ts';
import { productionSiteUrl } from '../../scripts/email-editor/publication-evidence.ts';
import { editorialSources, editorialDecision } from './editorial-workspace.ts';
import { received, requestId, testContext, latestCode, reply } from './email-editor.ts';

export const mergeSha = 'd'.repeat(40);
export async function publicationHarness(directory: string) {
  const context = testContext();
  const store = await EditorStore.open(path.join(directory, 'state'));
  const initial = received(context);
  const id = requestId(initial);
  await store.transact(() => initial);
  const prepared = await prepareEmailRequest(
    store,
    id,
    simulationPolicy,
    {
      main: async () => ({ sha: simulationPreview.baseSha, sources: editorialSources }),
      sourcesAt: async () => editorialSources,
      apply: async () => undefined,
    },
    async () => editorialDecision,
    context,
  );
  if (!prepared.preparationId) throw new Error('Missing preparation.');
  await deliverEmailRequest(
    store,
    prepared.preparationId,
    simulationPolicy,
    {
      validate: async () => 'c'.repeat(40),
      commit: async () => simulationPreview.headSha,
      push: async () => undefined,
    },
    {
      pullRequest: async () => ({
        number: simulationPreview.pullRequest,
        url: `https://github.com/ralph1985/palomares-del-campo/pull/${simulationPreview.pullRequest}`,
      }),
      observe: async () => simulationPreview,
    },
    context,
  );
  await store.transact((s) =>
    receiveMessage(s, reply(s, 2, `APROBAR ${latestCode(s)}`), simulationPolicy, context),
  );
  const s = await store.read();
  const preparation = s.preparations[0];
  const review = s.requests[0]?.review;
  if (!preparation || !review) throw new Error('Missing review.');
  const target: PublicationTarget = { preparation, review, treeSha: 'c'.repeat(40) };
  const remote = {
    preflight: vi.fn<PublicationRemote['preflight']>(async () => simulationPreview),
    merge: vi.fn<PublicationRemote['merge']>(async () => undefined),
    reconcile: vi.fn<PublicationRemote['reconcile']>(async () => mergeSha),
    production: vi.fn<PublicationRemote['production']>(async () => ({
      url: productionSiteUrl,
      deploymentId: 'dpl_production',
    })),
    backport: vi.fn<PublicationRemote['backport']>(
      async () => 'https://github.com/ralph1985/palomares-del-campo/pull/43',
    ),
  };
  const drain = vi.fn(async () => undefined);
  const run = () => publishEmailRequest(store, id, simulationPolicy, remote, drain, context);
  return { store, id, target, remote, drain, run, context };
}
