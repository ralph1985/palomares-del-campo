import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  prepareEmailRequest,
  type EditorialPlanner,
  type EditorialWorkspace,
} from '../../scripts/email-editor/preparation.ts';
import { EditorStore } from '../../scripts/email-editor/store.ts';
import { getRequest, transition, update } from '../../scripts/email-editor/core.ts';
import { reopenBlockedPreparation } from '../../scripts/email-editor/preparation-recovery.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import { parseState } from '../../scripts/email-editor/schema.ts';
import { parsePreparation } from '../../scripts/email-editor/preparation-schema.ts';
import {
  blockRequest,
  queueRequest,
  startEditing,
  markChecking,
} from '../../scripts/email-editor/workflow.ts';
import { simulationPolicy, simulatedMessage } from '../../scripts/email-editor/simulation.ts';
import { testContext, received, reply, requestId } from '../fixtures/email-editor.ts';
import { editorialSources, editorialDecision } from '../fixtures/editorial-workspace.ts';
import { editorialSnapshot, type EditorialDecision } from '../../scripts/email-editor/editorial.ts';
import { SharedWorktreeBusyError } from '../../scripts/email-editor/worktree.ts';

let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-preparation-test-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});

async function harness(decision: EditorialDecision = editorialDecision) {
  const context = testContext();
  const store = await EditorStore.open(path.join(temporary, 'state'));
  const initial = received(context);
  await store.transact(() => initial);
  const workspace = {
    main: vi.fn(async () => ({ sha: 'a'.repeat(40), sources: editorialSources })),
    sourcesAt: vi.fn(async () => editorialSources),
    apply: vi.fn<EditorialWorkspace['apply']>(async () => undefined),
  };
  const planner = vi.fn<EditorialPlanner>(async () => decision);
  const id = requestId(initial);
  const run = () => prepareEmailRequest(store, id, simulationPolicy, workspace, planner, context);
  return { context, store, workspace, planner, id, run };
}

describe('durable email editorial preparation', () => {
  it('reopens an operator-reviewed scope extension without deleting the old decision or fabricating an input', async () => {
    const h = await harness({
      action: 'clarify',
      message: 'Fuera del alcance actual.',
      changes: [],
    });
    await h.run();
    await h.store.transact((s) =>
      blockRequest(
        update(s, (draft) =>
          transition(getRequest(draft, h.id), 'received', 'operator-reviewed', h.context),
        ),
        h.id,
        'editorial-out-of-scope',
        simulationPolicy,
        h.context,
      ),
    );
    const before = await h.store.read();
    await h.store.transact((s) => reopenBlockedPreparation(s, h.id, simulationPolicy, h.context));
    h.planner.mockResolvedValueOnce(editorialDecision);
    expect((await h.run()).status).toBe('prepared');
    const next = await h.store.read();
    expect(next.preparations).toHaveLength(2);
    expect(next.preparations[0]?.status).toBe('superseded');
    expect(next.preparations[0]?.decision).toEqual(before.preparations[0]?.decision);
    expect(next.requests[0]?.messages).toEqual(before.requests[0]?.messages);
  });
  it('refuses to reopen preparations that already wrote a worktree', async () => {
    const h = await harness();
    await h.run();
    const blocked = await h.store.transact((s) =>
      blockRequest(s, h.id, 'editorial-out-of-scope', simulationPolicy, h.context),
    );
    expect(() => reopenBlockedPreparation(blocked, h.id, simulationPolicy, h.context)).toThrow(
      'safely',
    );
  });
  it('archives a failed validation without remote effects and keeps its preparation for inspection', async () => {
    const h = await harness();
    await h.run();
    const s = await h.store.transact((current) => {
      const withFailure = update(current, (draft) => {
        const p = draft.preparations[0];
        if (!p) throw new Error('Missing fixture.');
        draft.deliveries.push({
          preparationId: p.id,
          phase: 'failed',
          treeSha: null,
          headSha: null,
          pullRequest: null,
          problemNotified: false,
        });
      });
      return blockRequest(
        withFailure,
        h.id,
        'editorial-delivery-failed',
        simulationPolicy,
        h.context,
      );
    });
    const reopened = reopenBlockedPreparation(s, h.id, simulationPolicy, h.context);
    expect(reopened.preparations[0]?.status).toBe('superseded');
    expect(reopened.deliveries[0]?.phase).toBe('superseded');
    expect(reopened.requests[0]?.status).toBe('received');
    const unsafe = structuredClone(s);
    const d = unsafe.deliveries[0];
    if (d) d.headSha = 'a'.repeat(40);
    expect(() => reopenBlockedPreparation(unsafe, h.id, simulationPolicy, h.context)).toThrow(
      'safely',
    );
  });
  it('defers a busy shared Git lock and retries a recorded plan without asking Codex twice', async () => {
    const h = await harness();
    h.workspace.main.mockRejectedValueOnce(new SharedWorktreeBusyError());
    expect(await h.run()).toEqual({ preparationId: null, status: 'deferred' });
    expect((await h.store.read()).preparations).toEqual([]);
    h.workspace.apply.mockRejectedValueOnce(new SharedWorktreeBusyError());
    expect((await h.run()).status).toBe('planned');
    expect(getRequest(await h.store.read(), h.id).status).toBe('editing');
    expect((await h.run()).status).toBe('prepared');
    expect(h.planner).toHaveBeenCalledTimes(1);
  });
  it('records a safe base-read failure, preserving newer inputs if they arrive meanwhile', async () => {
    const h = await harness();
    h.workspace.main.mockRejectedValueOnce(new Error('private Git credential'));
    expect(await h.run()).toEqual({ preparationId: null, status: 'failed' });
    expect((await h.store.read()).outbox.at(-1)?.text).toContain('editorial-base-unavailable');
    await h.store.transact((state) =>
      receiveMessage(state, reply(state, 2, 'Nueva petición.'), simulationPolicy, h.context),
    );
    h.workspace.main.mockImplementationOnce(async () => {
      await h.store.transact((state) =>
        receiveMessage(state, reply(state, 3, 'Otra petición.'), simulationPolicy, h.context),
      );
      throw new Error('Unreachable');
    });
    expect((await h.run()).status).toBe('superseded');
    expect(getRequest(await h.store.read(), h.id).status).toBe('received');
  });
  it('records intent before model work and the plan before applying, then resumes without repeating work', async () => {
    const h = await harness();
    h.planner.mockImplementation(async () => {
      expect((await h.store.read()).preparations[0]?.status).toBe('planning');
      expect(getRequest(await h.store.read(), h.id).status).toBe('editing');
      return editorialDecision;
    });
    h.workspace.apply.mockImplementation(async (preparation) => {
      expect((await h.store.read()).preparations[0]).toEqual(preparation);
      expect(preparation.status).toBe('planned');
    });
    const result = await h.run();
    expect(result.status).toBe('prepared');
    expect(getRequest(await h.store.read(), h.id).status).toBe('checking');
    expect(await h.run()).toEqual(result);
    expect(h.planner).toHaveBeenCalledTimes(1);
    expect(h.workspace.apply).toHaveBeenCalledTimes(1);
    expect((await h.store.read()).outbox).toHaveLength(1);
  });
  it('enqueues a clarification on the original thread and includes it in the next conversation', async () => {
    const h = await harness({
      action: 'clarify',
      message: '¿Qué título quieres usar?',
      changes: [],
    });
    expect((await h.run()).status).toBe('clarified');
    const state = await h.store.read();
    expect(state.outbox.at(-1)).toMatchObject({
      text: '¿Qué título quieres usar?',
      inReplyTo: '<simulation-1@example.test>',
    });
    expect(h.workspace.apply).not.toHaveBeenCalled();
    await h.store.transact((current) =>
      receiveMessage(current, reply(current, 2, 'Caminar'), simulationPolicy, h.context),
    );
    h.planner.mockResolvedValue(editorialDecision);
    expect((await h.run()).status).toBe('prepared');
    expect(h.planner.mock.calls.at(-1)?.[1]).toContain('JARVIS: ¿Qué título quieres usar?');
    expect(h.planner.mock.calls.at(-1)?.[1]).toContain('Cliente: Caminar');
    expect((await h.store.read()).preparations).toHaveLength(2);
  });
  it('blocks out-of-scope requests and notifies the participant and administrator once', async () => {
    const h = await harness({ action: 'blocked', message: 'Fuera del catálogo.', changes: [] });
    expect((await h.run()).status).toBe('blocked');
    expect(getRequest(await h.store.read(), h.id).status).toBe('blocked');
    expect((await h.store.read()).outbox.map((item) => item.audience)).toEqual([
      'participant',
      'participant',
      'admin',
    ]);
    await h.run();
    expect((await h.store.read()).outbox).toHaveLength(3);
    expect(h.workspace.apply).not.toHaveBeenCalled();
  });
  it.each(['planner', 'apply', 'snapshot', 'invalid-plan'])(
    'preserves the request and reports a safe failure at %s',
    async (failure) => {
      const h = await harness();
      if (failure === 'planner') h.planner.mockRejectedValue(new Error('private credential'));
      if (failure === 'apply') h.workspace.apply.mockRejectedValue(new Error('private path'));
      if (failure === 'snapshot')
        h.workspace.sourcesAt.mockResolvedValue({
          ...editorialSources,
          'src/data/home.ts': editorialSources['src/data/home.ts'] + '// changed',
        });
      if (failure === 'invalid-plan')
        h.planner.mockResolvedValue({
          ...editorialDecision,
          changes: [{ fieldId: '.env', expectedValue: 'x', newValue: 'y' }],
        });
      expect((await h.run()).status).toBe('failed');
      const state = await h.store.read();
      expect(getRequest(state, h.id).status).toBe('blocked');
      expect(state.outbox.at(-1)?.text).toContain('editorial-preparation-failed');
      expect(JSON.stringify(state)).not.toContain('private credential');
      expect(JSON.stringify(state)).not.toContain('private path');
    },
  );
  it.each(['planning', 'applying', 'invalid-approval'])(
    'invalidates results when an input arrives during %s',
    async (phase) => {
      const h = await harness();
      const arrive = async () =>
        h.store.transact((state) =>
          receiveMessage(
            state,
            reply(
              state,
              2,
              phase === 'invalid-approval' ? 'APROBAR incorrecto' : 'Quiero otro título.',
            ),
            simulationPolicy,
            h.context,
          ),
        );
      if (phase === 'applying')
        h.workspace.apply.mockImplementation(async () => {
          await arrive();
        });
      else
        h.planner.mockImplementation(async () => {
          await arrive();
          return editorialDecision;
        });
      expect((await h.run()).status).toBe('superseded');
      expect(getRequest(await h.store.read(), h.id).status).toBe('received');
      if (phase !== 'applying') expect(h.workspace.apply).not.toHaveBeenCalled();
    },
  );
  it('keeps new instructions even if obsolete model work fails', async () => {
    const h = await harness();
    h.planner.mockImplementation(async () => {
      await h.store.transact((state) =>
        receiveMessage(state, reply(state, 2, 'Otra petición.'), simulationPolicy, h.context),
      );
      throw new Error('Model unavailable.');
    });
    expect((await h.run()).status).toBe('superseded');
    expect(getRequest(await h.store.read(), h.id).status).toBe('received');
  });
  it.each(['planning', 'planned'] as const)(
    'resumes durable %s state after a process restart',
    async (status) => {
      const h = await harness();
      await h.store.transact((state) => {
        const editing = startEditing(queueRequest(state, h.id, h.context), h.id, h.context);
        return update(editing, (draft) => {
          draft.preparations.push({
            id: 'restart',
            requestId: h.id,
            sourceMessageId: '<simulation-1@example.test>',
            baseSha: 'a'.repeat(40),
            snapshotDigest: editorialSnapshot(editorialSources).digest,
            branch: 'automation/web-edit-restart',
            status,
            decision: status === 'planned' ? editorialDecision : null,
          });
        });
      });
      expect((await h.run()).status).toBe('prepared');
      expect(h.workspace.main).not.toHaveBeenCalled();
      expect(h.planner).toHaveBeenCalledTimes(status === 'planned' ? 0 : 1);
    },
  );
  it('asks for readable text without sending quoted/unseparated content to Codex', async () => {
    const h = await harness();
    await h.store.transact((state) =>
      update(state, (draft) => {
        const input = getRequest(draft, h.id).messages[0];
        if (input) input.newText = null;
      }),
    );
    expect((await h.run()).status).toBe('clarified');
    expect(h.planner).not.toHaveBeenCalled();
  });
  it('allows mailbox transactions during model work but excludes another editing worker', async () => {
    const h = await harness();
    h.planner.mockImplementation(async () => {
      await h.store.mailSession(async () => {
        await h.store.transact((state) => state);
      });
      await expect(h.run()).rejects.toThrow('locked');
      return editorialDecision;
    });
    expect((await h.run()).status).toBe('prepared');
  });
  it('refuses other owners, nonqueued states and concurrent publication slots before model work', async () => {
    const h = await harness();
    await expect(
      prepareEmailRequest(
        h.store,
        h.id,
        { ...simulationPolicy, allowedSenders: ['other@example.test'] },
        h.workspace,
        h.planner,
        h.context,
      ),
    ).rejects.toThrow('authorized');
    await h.store.transact((state) =>
      markChecking(
        startEditing(queueRequest(state, h.id, h.context), h.id, h.context),
        h.id,
        '<simulation-1@example.test>',
        h.context,
      ),
    );
    await expect(h.run()).rejects.toThrow('not ready');
    await h.store.transact((state) =>
      receiveMessage(
        state,
        simulatedMessage(3, { messageId: '<new@example.test>' }),
        simulationPolicy,
        h.context,
      ),
    );
    const other = (await h.store.read()).requests[1]?.id;
    if (!other) throw new Error('Missing fixture.');
    await expect(
      prepareEmailRequest(h.store, other, simulationPolicy, h.workspace, h.planner, h.context),
    ).rejects.toThrow('slot');
    expect(h.planner).not.toHaveBeenCalled();
  });
  it('migrates older snapshots and validates preparation identities, decisions and relationships', async () => {
    const h = await harness();
    await h.run();
    const state = await h.store.read();
    const preparation = state.preparations[0];
    if (!preparation) throw new Error('Missing fixture.');
    const { preparations: omitted, ...legacy } = received(testContext());
    expect(omitted).toEqual([]);
    expect(parseState(legacy).preparations).toEqual([]);
    for (const change of [
      { branch: 'main' },
      { baseSha: 'x' },
      { status: 'planned', decision: null },
      { status: 'clarified' },
      { snapshotDigest: 'x' },
    ]) {
      expect(() => parsePreparation({ ...preparation, ...change })).toThrow();
    }
    expect(() => parseState({ ...state, preparations: [preparation, preparation] })).toThrow();
    expect(() =>
      parseState({
        ...state,
        preparations: [{ ...preparation, sourceMessageId: '<unknown@example.test>' }],
      }),
    ).toThrow('bound');
  });
});
