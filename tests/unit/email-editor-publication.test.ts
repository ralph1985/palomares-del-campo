import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publicationHarness, mergeSha } from '../fixtures/email-editor-publication.ts';
import {
  PublicationRejectedError,
  PublicationReviewOutdatedError,
} from '../../scripts/email-editor/publication.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import { update } from '../../scripts/email-editor/core.ts';
import { parseState } from '../../scripts/email-editor/schema.ts';
import { latestCode, reply } from '../fixtures/email-editor.ts';
import { simulationPolicy, simulationPreview } from '../../scripts/email-editor/simulation.ts';

let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-publication-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
describe('durable controlled publication', () => {
  it('queues a fresh preparation when main or the PR head moves before any merge intent', async () => {
    const h = await publicationHarness(temporary);
    h.remote.preflight.mockRejectedValueOnce(new PublicationReviewOutdatedError('base moved'));
    expect(await h.run()).toBe('review_outdated');
    const state = await h.store.read();
    expect(state.requests[0]?.status).toBe('queued');
    expect(state.requests[0]?.review).toBeNull();
    expect(state.requests[0]?.reviewHistory[0]?.consumed).toBe(false);
    expect(state.publications).toEqual([]);
    expect(h.remote.merge).not.toHaveBeenCalled();
  });
  it('does not requeue an uncertain merge when main changes after the durable intent', async () => {
    const h = await publicationHarness(temporary);
    h.remote.merge.mockRejectedValueOnce(new Error('timeout'));
    await h.run();
    h.remote.reconcile.mockRejectedValueOnce(new PublicationReviewOutdatedError('base moved'));
    expect(await h.run()).toBe('blocked');
    expect((await h.store.read()).publications[0]?.phase).toBe('blocked');
    expect((await h.store.read()).requests[0]?.reviewHistory[0]?.consumed).toBe(true);
    expect(h.remote.merge).toHaveBeenCalledTimes(1);
  });
  it.each(['publishing', 'published'])(
    'does not turn a repeated approval while %s into a new request',
    async (status) => {
      const h = await publicationHarness(temporary);
      const code = latestCode(await h.store.read());
      if (status === 'publishing') h.remote.production.mockResolvedValueOnce(null);
      await h.run();
      await h.store.transact((s) =>
        receiveMessage(s, reply(s, 3, `APROBAR ${code}`), simulationPolicy, h.context),
      );
      const state = await h.store.read();
      expect(state.requests).toHaveLength(1);
      expect(state.requests[0]?.status).toBe(status);
      expect(state.requests[0]?.review?.consumed).toBe(true);
      expect(await h.run()).toBe('complete');
      expect(h.remote.merge).toHaveBeenCalledTimes(1);
    },
  );
  it('backs up and consumes exactly one approval before merging; verifies production and queues one confirmation', async () => {
    const h = await publicationHarness(temporary);
    h.remote.merge.mockImplementationOnce(async () => {
      const state = await h.store.read();
      expect(state.publications[0]?.phase).toBe('merging');
      expect(state.requests[0]?.review?.consumed).toBe(true);
      const backups = (await fs.readdir(path.join(temporary, 'state'))).filter((f) =>
        f.startsWith('before-publication-'),
      );
      expect(backups).toHaveLength(1);
      const file = path.join(temporary, 'state', backups[0] ?? '');
      expect((await fs.stat(file)).mode & 0o077).toBe(0);
      const raw: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
      expect(parseState(raw).requests[0]?.review?.consumed).toBe(false);
    });
    expect(await h.run()).toBe('complete');
    expect(await h.run()).toBe('complete');
    const state = await h.store.read();
    expect(h.remote.merge).toHaveBeenCalledTimes(1);
    expect(h.drain).toHaveBeenCalledTimes(1);
    expect(state.requests[0]?.publication?.productionSha).toBe(mergeSha);
    expect(state.publications[0]?.deploymentId).toBe('dpl_production');
    expect(
      state.outbox.filter((m) => m.text.startsWith('El cambio ya está publicado')),
    ).toHaveLength(1);
  });
  it('does not execute a stored merge intent again after a timeout, even when GitHub still reports open', async () => {
    const h = await publicationHarness(temporary);
    h.remote.merge.mockRejectedValueOnce(new Error('private transport diagnostics'));
    expect(await h.run()).toBe('deferred');
    h.remote.reconcile.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect(await h.run()).toBe('deferred');
    expect(await h.run()).toBe('deferred');
    expect(h.remote.merge).toHaveBeenCalledTimes(1);
    expect((await h.store.read()).outbox.filter((m) => m.audience === 'admin')).toHaveLength(1);
    expect(JSON.stringify(await h.store.read())).not.toContain('private transport diagnostics');
    expect(await h.run()).toBe('complete');
    expect(h.remote.merge).toHaveBeenCalledTimes(1);
  });
  it('polls production once per call, retaining its verified merge across restarts', async () => {
    const h = await publicationHarness(temporary);
    h.remote.production.mockResolvedValueOnce(null);
    expect(await h.run()).toBe('waiting_production');
    expect((await h.store.read()).requests[0]?.status).toBe('publishing');
    expect(h.remote.production).toHaveBeenCalledTimes(1);
    expect(await h.run()).toBe('complete');
    expect(h.remote.merge).toHaveBeenCalledTimes(1);
  });
  it('keeps new instructions received during publication as a separate request', async () => {
    const h = await publicationHarness(temporary);
    h.remote.production.mockResolvedValueOnce(null);
    await h.run();
    await h.store.transact((s) =>
      receiveMessage(s, reply(s, 3, 'También cambia el teléfono.'), simulationPolicy, h.context),
    );
    const state = await h.store.read();
    expect(state.requests).toHaveLength(2);
    expect(state.requests[0]?.review?.consumed).toBe(true);
    expect(state.requests[1]?.status).toBe('received');
    expect(await h.run()).toBe('complete');
    expect((await h.store.read()).requests[1]?.status).toBe('received');
  });
  it('does not consume an approval if the final inbox poll contains a correction', async () => {
    const h = await publicationHarness(temporary);
    h.drain.mockImplementationOnce(async () => {
      await h.store.transact((s) =>
        receiveMessage(s, reply(s, 3, 'Mejor otro texto.'), simulationPolicy, h.context),
      );
    });
    expect(await h.run()).toBe('deferred');
    expect(h.remote.merge).not.toHaveBeenCalled();
    expect((await h.store.read()).requests[0]?.review).toBeNull();
    expect((await h.store.read()).publications).toEqual([]);
  });
  it('refuses to merge if draining the mailbox fails or leaves a backlog', async () => {
    const h = await publicationHarness(temporary);
    h.drain.mockRejectedValueOnce(new Error('backlog'));
    expect(await h.run()).toBe('deferred');
    expect(h.remote.merge).not.toHaveBeenCalled();
    expect((await h.store.read()).requests[0]?.review?.consumed).toBe(false);
  });
  it('blocks stale base/head evidence without merging or reusing its code', async () => {
    const h = await publicationHarness(temporary);
    h.remote.preflight.mockRejectedValueOnce(new PublicationRejectedError('stale'));
    expect(await h.run()).toBe('blocked');
    expect(h.remote.merge).not.toHaveBeenCalled();
    expect((await h.store.read()).requests[0]?.review).toBeNull();
  });
  it('invalidates an observation that differs from the approved version', async () => {
    const h = await publicationHarness(temporary);
    h.remote.preflight.mockResolvedValueOnce({ ...simulationPreview, baseSha: 'f'.repeat(40) });
    expect(await h.run()).toBe('deferred');
    expect(h.remote.merge).not.toHaveBeenCalled();
    expect((await h.store.read()).requests[0]?.status).toBe('queued');
  });
  it('records production failure after merge without confirming publication or attempting rollback', async () => {
    const h = await publicationHarness(temporary);
    h.remote.production.mockRejectedValueOnce(new PublicationRejectedError('production error'));
    expect(await h.run()).toBe('blocked');
    const state = await h.store.read();
    expect(state.publications[0]?.mergeSha).toBe(mergeSha);
    expect(state.requests[0]?.publication).toBeNull();
    expect(state.outbox.some((m) => m.text.startsWith('El cambio ya está publicado'))).toBe(false);
    expect(state.outbox.some((m) => m.text.startsWith('El cambio ya se ha fusionado'))).toBe(true);
    expect(await h.run()).toBe('blocked');
    expect(h.remote.merge).toHaveBeenCalledTimes(1);
  });
  it('times out production verification and requires operator intervention', async () => {
    const h = await publicationHarness(temporary);
    h.remote.production.mockResolvedValue(null);
    expect(await h.run()).toBe('waiting_production');
    h.context.now = () => '2026-12-12T12:31:00.000Z';
    expect(await h.run()).toBe('blocked');
    expect(h.remote.merge).toHaveBeenCalledTimes(1);
  });
  it('reconciles an interrupted internal PR after publication without remerging or duplicating the notification', async () => {
    const h = await publicationHarness(temporary);
    h.remote.backport.mockRejectedValueOnce(new Error('lost response'));
    expect(await h.run()).toBe('deferred');
    expect((await h.store.read()).requests[0]?.status).toBe('published');
    expect((await h.store.read()).publications[0]?.phase).toBe('backport');
    expect(await h.run()).toBe('complete');
    expect(h.remote.merge).toHaveBeenCalledTimes(1);
    expect(
      (await h.store.read()).outbox.filter((m) => m.text.startsWith('El cambio ya está publicado')),
    ).toHaveLength(1);
  });
  it('rejects altered checkpoints and reads legacy snapshots with no publication attempts', async () => {
    const h = await publicationHarness(temporary);
    await h.run();
    const state = await h.store.read();
    expect(() =>
      update(state, (s) => {
        const p = s.publications[0];
        if (p) p.treeSha = 'f'.repeat(40);
      }),
    ).toThrow('bound');
    expect(() =>
      update(state, (s) => {
        const p = s.publications[0];
        if (p) p.review.headSha = 'f'.repeat(40);
      }),
    ).toThrow('bound');
    const legacy: Record<string, unknown> = { ...state };
    delete legacy.publications;
    expect(parseState(legacy).publications).toEqual([]);
  });
});
