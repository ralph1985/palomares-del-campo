import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicationHarness } from '../fixtures/email-editor-publication.ts';
import {
  cleanupPublishedWorktree,
  type PublishedWorktreeCleaner,
} from '../../scripts/email-editor/worktree-cleanup.ts';
import { simulationPolicy } from '../../scripts/email-editor/simulation.ts';
import { update } from '../../scripts/email-editor/core.ts';
import { parseState } from '../../scripts/email-editor/schema.ts';
import { SharedWorktreeBusyError } from '../../scripts/email-editor/worktree.ts';

let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'cleanup-publication-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
describe('published worktree cleanup', () => {
  async function harness() {
    const h = await publicationHarness(temporary);
    const cleaner = { remove: vi.fn<PublishedWorktreeCleaner['remove']>(async () => undefined) };
    const cleanup = () => cleanupPublishedWorktree(h.store, simulationPolicy, cleaner, h.context);
    return { ...h, cleaner, cleanup };
  }
  it('only removes after approved merge, verified production and complete publication, preserving its history', async () => {
    const h = await harness();
    expect(await h.cleanup()).toEqual({ phase: 'idle' });
    h.remote.production.mockResolvedValueOnce(null);
    await h.run();
    expect(await h.cleanup()).toEqual({ phase: 'idle' });
    const incomplete = await h.store.read();
    expect(incomplete.publications[0]?.worktreeCleanup).toBe('pending');
    const invalid = structuredClone(incomplete);
    const p = invalid.publications[0];
    if (!p) throw Error('Fixture');
    p.worktreeCleanup = 'removed';
    expect(() => parseState(invalid)).toThrow('checkpoint');
    await h.run();
    const published = await h.store.read();
    expect(await h.cleanup()).toEqual({ phase: 'removed' });
    const after = await h.store.read();
    expect(after.publications[0]?.worktreeCleanup).toBe('removed');
    expect(after.requests).toEqual(published.requests);
    expect(after.preparations).toEqual(published.preparations);
    expect(after.deliveries).toEqual(published.deliveries);
    expect(after.outbox).toEqual(published.outbox);
    expect(h.cleaner.remove).toHaveBeenCalledWith(h.target.preparation, h.target.review.headSha);
    expect(
      (await fs.readdir(path.join(temporary, 'state'))).some((f) =>
        f.startsWith('before-publication-'),
      ),
    ).toBe(true);
    expect(await h.cleanup()).toEqual({ phase: 'idle' });
    expect(h.cleaner.remove).toHaveBeenCalledTimes(1);
  });
  it('keeps existing archived publications outside automatic cleanup', async () => {
    const h = await harness();
    await h.run();
    await h.store.transact((s) =>
      update(s, (d) => {
        const p = d.publications[0];
        if (!p) throw Error('Fixture');
        delete p.worktreeCleanup;
      }),
    );
    expect(await h.cleanup()).toEqual({ phase: 'idle' });
    expect(h.cleaner.remove).not.toHaveBeenCalled();
  });
  it('retains a changed or unverifiable worktree and notifies the responsible once', async () => {
    const h = await harness();
    await h.run();
    h.cleaner.remove.mockRejectedValue(new Error('Dirty worktree'));
    const before = await h.store.read();
    expect(await h.cleanup()).toEqual({ phase: 'retained' });
    const after = await h.store.read();
    expect(after.requests[0]?.status).toBe('published');
    expect(after.outbox).toHaveLength(before.outbox.length + 1);
    expect(after.outbox.at(-1)?.audience).toBe('admin');
    await h.cleanup();
    expect((await h.store.read()).outbox).toEqual(after.outbox);
  });
  it('resumes a busy shared Git lock without treating it as permission to discard changes', async () => {
    const h = await harness();
    await h.run();
    h.cleaner.remove.mockRejectedValueOnce(new SharedWorktreeBusyError());
    expect(await h.cleanup()).toEqual({ phase: 'deferred' });
    expect((await h.store.read()).publications[0]?.worktreeCleanup).toBe('removing');
    expect(await h.cleanup()).toEqual({ phase: 'removed' });
  });
  it('does not overlap another worker', async () => {
    const h = await harness();
    await h.run();
    expect(await h.store.workerSession(h.cleanup)).toEqual({ phase: 'deferred' });
    expect(h.cleaner.remove).not.toHaveBeenCalled();
  });
  it('keeps removal intent durable if saving completion is interrupted', async () => {
    const h = await harness();
    await h.run();
    const transact = h.store.transact.bind(h.store);
    let calls = 0;
    const spy = vi.spyOn(h.store, 'transact').mockImplementation(async (change) => {
      if (++calls === 2) throw Error('Interrupted checkpoint');
      return transact(change);
    });
    await expect(h.cleanup()).rejects.toThrow('Interrupted');
    spy.mockRestore();
    expect((await h.store.read()).publications[0]?.worktreeCleanup).toBe('removing');
    expect(await h.cleanup()).toEqual({ phase: 'removed' });
  });
});
