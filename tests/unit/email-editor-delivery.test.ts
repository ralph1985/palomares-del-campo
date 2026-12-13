import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deliverEmailRequest,
  DeliveryRejectedError,
  type DeliveryRemote,
} from '../../scripts/email-editor/delivery.ts';
import { prepareEmailRequest } from '../../scripts/email-editor/preparation.ts';
import { EditorStore } from '../../scripts/email-editor/store.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import { update } from '../../scripts/email-editor/core.ts';
import { parseState } from '../../scripts/email-editor/schema.ts';
import { reconcileFailedPreview } from '../../scripts/email-editor/delivery-recovery.ts';
import { SharedWorktreeBusyError } from '../../scripts/email-editor/worktree.ts';
import { simulationPolicy, simulationPreview } from '../../scripts/email-editor/simulation.ts';
import { editorialSources, editorialDecision } from '../fixtures/editorial-workspace.ts';
import { received, reply, requestId, testContext } from '../fixtures/email-editor.ts';

let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-delivery-test-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
async function harness() {
  const context = testContext();
  const store = await EditorStore.open(path.join(temporary, 'state'));
  const state = received(context);
  await store.transact(() => state);
  const id = requestId(state);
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
  const preparationId = prepared.preparationId;
  const workspace = {
    validate: vi.fn(async () => 'c'.repeat(40)),
    commit: vi.fn(async () => simulationPreview.headSha),
    push: vi.fn(async () => undefined),
  };
  const remote = {
    pullRequest: vi.fn(async () => ({
      number: simulationPreview.pullRequest,
      url: `https://github.com/ralph1985/palomares-del-campo/pull/${simulationPreview.pullRequest}`,
    })),
    observe: vi.fn<DeliveryRemote['observe']>(async () => simulationPreview),
  };
  const run = () =>
    deliverEmailRequest(store, preparationId, simulationPolicy, workspace, remote, context);
  return { context, store, id, preparationId, workspace, remote, run };
}
describe('durable commit, PR and Preview delivery', () => {
  it('reconciles a failed Preview only with matching fresh evidence and retains cancelled notices', async () => {
    const h = await harness();
    h.remote.observe.mockRejectedValueOnce(new DeliveryRejectedError('access'));
    expect(await h.run()).toBe('failed');
    const failed = await h.store.read();
    expect(() =>
      reconcileFailedPreview(
        failed,
        h.preparationId,
        { ...simulationPreview, headSha: 'f'.repeat(40) },
        simulationPolicy,
        h.context,
      ),
    ).toThrow('evidence');
    await h.store.transact((state) =>
      reconcileFailedPreview(
        state,
        h.preparationId,
        simulationPreview,
        simulationPolicy,
        h.context,
      ),
    );
    const restored = await h.store.read();
    expect(restored.deliveries[0]?.phase).toBe('offered');
    expect(restored.requests[0]?.status).toBe('awaiting_approval');
    expect(restored.outbox.filter((item) => item.status === 'cancelled')).toHaveLength(2);
    expect(restored.outbox.at(-1)?.text).toContain('APROBAR ');
    expect(() =>
      reconcileFailedPreview(
        restored,
        h.preparationId,
        simulationPreview,
        simulationPolicy,
        h.context,
      ),
    ).toThrow();
  });
  it('records each intent before the effect and offers exactly one reviewed version', async () => {
    const h = await harness();
    const phase = async (name: string) =>
      expect((await h.store.read()).deliveries[0]?.phase).toBe(name);
    h.workspace.validate.mockImplementationOnce(async () => {
      await phase('validating');
      return 'c'.repeat(40);
    });
    h.workspace.commit.mockImplementationOnce(async () => {
      await phase('committing');
      return simulationPreview.headSha;
    });
    h.workspace.push.mockImplementationOnce(async () => {
      await phase('pushing');
    });
    h.remote.pullRequest.mockImplementationOnce(async () => {
      await phase('opening_pr');
      return {
        number: simulationPreview.pullRequest,
        url: `https://github.com/ralph1985/palomares-del-campo/pull/${simulationPreview.pullRequest}`,
      };
    });
    h.remote.observe.mockImplementationOnce(async () => {
      await phase('waiting_preview');
      return simulationPreview;
    });
    expect(await h.run()).toBe('offered');
    const state = await h.store.read();
    expect(state.requests[0]?.status).toBe('awaiting_approval');
    expect(state.outbox.at(-1)?.text).toContain('APROBAR ');
    expect(await h.run()).toBe('offered');
    expect(h.workspace.commit).toHaveBeenCalledTimes(1);
    expect((await h.store.read()).outbox).toHaveLength(state.outbox.length);
  });
  it('returns while checks are pending, then resumes without repeating earlier effects', async () => {
    const h = await harness();
    h.remote.observe.mockResolvedValueOnce(null);
    expect(await h.run()).toBe('waiting_preview');
    expect((await h.store.read()).requests[0]?.status).toBe('checking');
    expect(await h.run()).toBe('offered');
    expect(h.workspace.validate).toHaveBeenCalledTimes(1);
    expect(h.remote.pullRequest).toHaveBeenCalledTimes(1);
  });
  it.each(['commit', 'push', 'pullRequest'] as const)(
    'reconciles an uncertain %s outcome instead of skipping its durable intent',
    async (step) => {
      const h = await harness();
      const effect = step === 'pullRequest' ? h.remote.pullRequest : h.workspace[step];
      effect.mockRejectedValueOnce(new Error('private remote diagnostic'));
      expect(await h.run()).toBe('deferred');
      const size = (await h.store.read()).outbox.length;
      effect.mockRejectedValueOnce(new Error('temporary error'));
      expect(await h.run()).toBe('deferred');
      expect((await h.store.read()).outbox).toHaveLength(size);
      expect(await h.run()).toBe('offered');
      expect(JSON.stringify(await h.store.read())).not.toContain('private remote diagnostic');
      expect(h.workspace.validate).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['validate', 'observe'] as const)(
    'blocks a rejected %s result and notifies without offering approval',
    async (step) => {
      const h = await harness();
      const effect = step === 'validate' ? h.workspace.validate : h.remote.observe;
      effect.mockRejectedValueOnce(new DeliveryRejectedError('unsafe'));
      expect(await h.run()).toBe('failed');
      expect((await h.store.read()).requests[0]?.status).toBe('blocked');
      expect((await h.store.read()).requests[0]?.review).toBeNull();
      expect(await h.run()).toBe('failed');
    },
  );
  it('defers a shared Git lock without notifying the client as an error', async () => {
    const h = await harness();
    h.workspace.push.mockRejectedValueOnce(new SharedWorktreeBusyError());
    expect(await h.run()).toBe('deferred');
    expect((await h.store.read()).outbox).toHaveLength(1);
    expect(await h.run()).toBe('offered');
  });
  it('refuses Preview evidence for a different commit', async () => {
    const h = await harness();
    h.remote.observe.mockResolvedValueOnce({ ...simulationPreview, headSha: 'f'.repeat(40) });
    expect(await h.run()).toBe('failed');
    expect((await h.store.read()).requests[0]?.review).toBeNull();
  });
  it.each(['commit', 'observe', 'error'] as const)(
    'keeps new instructions received during %s and invalidates the old delivery',
    async (stage) => {
      const h = await harness();
      const arrive = async () =>
        h.store.transact((state) =>
          receiveMessage(state, reply(state, 2, 'Otro cambio.'), simulationPolicy, h.context),
        );
      if (stage === 'commit')
        h.workspace.commit.mockImplementationOnce(async () => {
          await arrive();
          return simulationPreview.headSha;
        });
      else
        h.remote.observe.mockImplementationOnce(async () => {
          await arrive();
          if (stage === 'error') throw new Error('failure');
          return simulationPreview;
        });
      expect(await h.run()).toBe('superseded');
      expect((await h.store.read()).requests[0]?.status).toBe('received');
      expect((await h.store.read()).requests[0]?.review).toBeNull();
      if (stage === 'commit') expect(h.workspace.push).not.toHaveBeenCalled();
    },
  );
  it('rejects unknown attempts and revoked senders; validates delivery evidence on read', async () => {
    const h = await harness();
    await expect(
      deliverEmailRequest(h.store, 'unknown', simulationPolicy, h.workspace, h.remote, h.context),
    ).rejects.toThrow('ready');
    await expect(
      deliverEmailRequest(
        h.store,
        h.preparationId,
        { ...simulationPolicy, allowedSenders: ['other@example.test'] },
        h.workspace,
        h.remote,
        h.context,
      ),
    ).rejects.toThrow('authorized');
    await h.run();
    const state = await h.store.read();
    const delivery = state.deliveries[0];
    if (!delivery) throw new Error('Missing fixture.');
    for (const change of [
      { treeSha: null },
      { headSha: null },
      { pullRequest: null },
      { preparationId: 'unknown' },
      { pullRequest: { number: 1, url: 'https://evil.test/' } },
    ])
      expect(() => parseState({ ...state, deliveries: [{ ...delivery, ...change }] })).toThrow();
    expect(() => parseState({ ...state, deliveries: [delivery, delivery] })).toThrow();
    const { deliveries: omitted, ...legacy } = received(testContext());
    expect(omitted).toEqual([]);
    expect(parseState(legacy).deliveries).toEqual([]);
    await h.store.transact((state) => update(state, () => undefined));
  });
});
