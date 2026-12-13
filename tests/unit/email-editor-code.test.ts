import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  codePath,
  parseCodePlan,
  parseCodeResult,
  type CodePlan,
} from '../../scripts/email-editor/code-plan.ts';
import {
  codeConversation,
  prepareCodeRequest,
  prepareWebsiteRequest,
} from '../../scripts/email-editor/code-preparation.ts';
import { codeAgentPrompt, editCodeWithCodex } from '../../scripts/email-editor/code-agent.ts';
import { codePermissionArguments, executable } from '../../scripts/email-editor/code-sandbox.ts';
import { codeDigest } from '../../scripts/email-editor/code-files.ts';
import { parsePreparation } from '../../scripts/email-editor/preparation-schema.ts';
import { EditorStore } from '../../scripts/email-editor/store.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import { simulationPolicy } from '../../scripts/email-editor/simulation.ts';
import { SharedWorktreeBusyError } from '../../scripts/email-editor/worktree.ts';
import { received, requestId, testContext, reply } from '../fixtures/email-editor.ts';
import { update } from '../../scripts/email-editor/core.ts';
import type { WorkflowContext, EditorialPreparation } from '../../scripts/email-editor/types.ts';
import { GitCodeWorkspace, type CodeWorkspace } from '../../scripts/email-editor/code-workspace.ts';
import type { EditorialPlannerTransport } from '../../scripts/email-editor/editorial-planner.ts';
import { prepareEmailRequest } from '../../scripts/email-editor/preparation.ts';
import { editorialSources, editorialDecision } from '../fixtures/editorial-workspace.ts';
import { reopenBlockedPreparation } from '../../scripts/email-editor/preparation-recovery.ts';
import { selectWorkerTask, runAutomaticWorker } from '../../scripts/email-editor/worker.ts';

let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'code-editor-test-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});
const base = 'a'.repeat(40);
const plan: CodePlan = {
  action: 'ready',
  message: 'Foto con presentación más cuadrada.',
  files: [
    {
      path: 'src/components/photo.astro',
      before: 'b'.repeat(40),
      after: 'c'.repeat(64),
      bytes: 120,
    },
  ],
};
async function harness() {
  const context = testContext();
  const store = await EditorStore.open(path.join(temporary, 'state'));
  await store.transact(() => received(context));
  const id = requestId(await store.read());
  const workspace = {
    base: vi.fn<CodeWorkspace['base']>(async () => ({ sha: base, digest: codeDigest(base) })),
    edit: vi.fn<CodeWorkspace['edit']>(async () => structuredClone(plan)),
    verify: vi.fn<CodeWorkspace['verify']>(async () => undefined),
  };
  const run = (ctx: WorkflowContext = context) =>
    prepareCodeRequest(store, id, simulationPolicy, workspace, ctx);
  return { context, store, id, workspace, run };
}
describe('general website code preparation', () => {
  it('starts a new worker generation after an operator scope extension and retains the halted attempt', async () => {
    const h = await harness();
    h.workspace.edit.mockResolvedValue({ action: 'blocked', message: 'Previous scope', files: [] });
    await h.run();
    await h.store.transact((s) =>
      update(s, (d) => {
        const message = d.requests[0]?.messages[0];
        if (!message) throw new Error('Fixture');
        d.workerJobs.push({
          requestId: h.id,
          sourceMessageId: message.messageId,
          operation: 'prepare',
          checkpoint: 'received',
          startedAt: Date.parse(h.context.now()) - 3 * 3600000,
          failures: 3,
          nextAttemptAt: 0,
          halted: true,
        });
      }),
    );
    await h.store.backup();
    await h.store.transact((s) => reopenBlockedPreparation(s, h.id, simulationPolicy, h.context));
    expect(selectWorkerTask(await h.store.read(), simulationPolicy, true)?.generation).toBe(1);
    const prepare = vi.fn(async () => ({ preparationId: null, status: 'clarified' }));
    const result = await runAutomaticWorker(
      h.store,
      simulationPolicy,
      {
        poll: async () => ({
          initialized: true,
          caughtUp: true,
          admitted: 0,
          inspected: 0,
          skipped: 0,
          sent: 0,
          uncertain: 0,
        }),
        prepare,
        deliver: async () => 'deferred',
        publish: async () => 'deferred',
      },
      true,
      3,
      h.context,
    );
    expect(result.phase).toBe('clarified');
    expect(prepare).toHaveBeenCalledTimes(1);
    const jobs = (await h.store.read()).workerJobs;
    expect(jobs[0]?.halted).toBe(true);
    expect(jobs[1]?.generation).toBe(1);
  });
  it('routes new requests to code while preserving an already prepared legacy attempt', async () => {
    const h = await harness();
    class FixtureWorkspace extends GitCodeWorkspace {
      override base() {
        return h.workspace.base();
      }
      override edit(preparation: EditorialPreparation, conversation: readonly string[]) {
        return h.workspace.edit(preparation, conversation);
      }
      override verify(preparation: EditorialPreparation) {
        return h.workspace.verify(preparation);
      }
    }
    const workspace = new FixtureWorkspace(process.cwd(), path.join(temporary, 'state'));
    expect(
      (await prepareWebsiteRequest(h.store, h.id, simulationPolicy, workspace, h.context)).status,
    ).toBe('prepared');
    expect((await h.store.read()).preparations[0]?.engine).toBe('code');
  });
  it('keeps the legacy renderer for durable attempts created before the upgrade', async () => {
    const h = await harness();
    await prepareEmailRequest(
      h.store,
      h.id,
      simulationPolicy,
      {
        main: async () => ({ sha: base, sources: editorialSources }),
        sourcesAt: async () => editorialSources,
        apply: async () => undefined,
      },
      async () => editorialDecision,
      h.context,
    );
    const before = await h.store.read();
    const workspace = new GitCodeWorkspace(process.cwd(), path.join(temporary, 'state'));
    expect(
      (await prepareWebsiteRequest(h.store, h.id, simulationPolicy, workspace, h.context)).status,
    ).toBe('prepared');
    expect(await h.store.read()).toEqual(before);
    expect(h.workspace.edit).not.toHaveBeenCalled();
  });
  it('discards a result if a correction arrives during its final verification', async () => {
    const h = await harness();
    h.workspace.verify.mockImplementation(async () => {
      await h.store.transact((s) =>
        receiveMessage(s, reply(s, 2, 'Cambia el encuadre también.'), simulationPolicy, h.context),
      );
    });
    expect((await h.run()).status).toBe('superseded');
    expect((await h.store.read()).requests[0]?.status).toBe('received');
  });
  it('edits presentation without requiring catalog fields and resumes without another model call', async () => {
    const h = await harness();
    expect((await h.run()).status).toBe('prepared');
    const state = await h.store.read();
    const p = state.preparations[0];
    expect(p).toMatchObject({
      engine: 'code',
      decision: null,
      codePlan: plan,
      status: 'prepared',
      baseSha: base,
    });
    expect(state.requests[0]?.status).toBe('checking');
    expect((await h.run()).status).toBe('prepared');
    expect(h.workspace.edit).toHaveBeenCalledTimes(1);
    expect(h.workspace.verify).toHaveBeenCalledTimes(1);
    expect(p && parsePreparation(p).codePlan).toEqual(plan);
  });
  it('asks a concrete clarification once and does not attempt delivery', async () => {
    const h = await harness();
    h.workspace.edit.mockResolvedValue({
      action: 'clarify',
      message: '¿En qué página está la foto?',
      files: [],
    });
    expect((await h.run()).status).toBe('clarified');
    const state = await h.store.read();
    expect(state.requests[0]?.status).toBe('clarifying');
    expect(state.outbox.at(-1)?.text).toBe('¿En qué página está la foto?');
    await h.run();
    expect(h.workspace.edit).toHaveBeenCalledTimes(1);
    expect(h.workspace.verify).not.toHaveBeenCalled();
  });
  it('does not send unreadable quoted text to the code agent', async () => {
    const h = await harness();
    await h.store.transact((s) =>
      update(s, (d) => {
        const message = d.requests[0]?.messages[0];
        if (!message) throw new Error('Fixture');
        message.newText = null;
      }),
    );
    expect((await h.run()).status).toBe('clarified');
    expect(h.workspace.edit).not.toHaveBeenCalled();
  });
  it('blocks infrastructure requests, unauthorized participants and invalid ready results', async () => {
    const h = await harness();
    h.workspace.edit.mockResolvedValue({
      action: 'blocked',
      message: 'Cambiar credenciales requiere al responsable.',
      files: [],
    });
    expect((await h.run()).status).toBe('blocked');
    expect((await h.store.read()).requests[0]?.status).toBe('blocked');
    await expect(
      prepareCodeRequest(
        h.store,
        h.id,
        { ...simulationPolicy, allowedSenders: ['other@example.test'] },
        h.workspace,
      ),
    ).rejects.toThrow('Unauthorized');
  });
  it('retains failed and uncertain edits and reports a failure once', async () => {
    const h = await harness();
    h.workspace.edit.mockRejectedValue(new Error('Interrupted'));
    expect((await h.run()).status).toBe('failed');
    const state = await h.store.read();
    await h.run();
    expect((await h.store.read()).outbox).toEqual(state.outbox);
    expect(h.workspace.edit).toHaveBeenCalledTimes(1);
  });
  it('does not offer an obsolete result when the customer replies during editing', async () => {
    const h = await harness();
    h.workspace.edit.mockImplementation(async () => {
      await h.store.transact((s) =>
        receiveMessage(s, reply(s, 2, 'Mejor solo la segunda foto.'), simulationPolicy, h.context),
      );
      return structuredClone(plan);
    });
    expect((await h.run()).status).toBe('superseded');
    expect((await h.store.read()).requests[0]?.status).toBe('received');
    expect(h.workspace.verify).not.toHaveBeenCalled();
  });
  it('defers a shared Git lease and keeps a durable planned result for resume', async () => {
    const h = await harness();
    h.workspace.base.mockRejectedValueOnce(new SharedWorktreeBusyError());
    expect((await h.run()).status).toBe('deferred');
    h.workspace.verify.mockRejectedValueOnce(new SharedWorktreeBusyError());
    expect((await h.run()).status).toBe('deferred');
    expect((await h.store.read()).preparations[0]?.status).toBe('planned');
    expect((await h.run()).status).toBe('prepared');
    expect(h.workspace.edit).toHaveBeenCalledTimes(1);
  });
  it('blocks a missing main base without creating an attempt', async () => {
    const h = await harness();
    h.workspace.base.mockRejectedValue(new Error('Unavailable'));
    expect((await h.run()).status).toBe('failed');
    expect((await h.store.read()).preparations).toHaveLength(0);
  });
  it('does not invoke code editing for a terminal request or an unfinished legacy attempt', async () => {
    const h = await harness();
    await h.run();
    await h.store.transact((s) =>
      update(s, (d) => {
        const p = d.preparations[0];
        if (!p) throw new Error('Fixture');
        p.status = 'superseded';
      }),
    );
    await expect(h.run()).rejects.toThrow('not ready');
  });
});
describe('code edit contracts and isolation configuration', () => {
  it.each([0, Infinity, 600001])(
    'rejects invalid agent timeout %s before invoking the model',
    async (timeoutMs) => {
      const bin = path.join(temporary, 'bin');
      await fs.mkdir(bin);
      await fs.writeFile(path.join(bin, 'codex'), 'fixture', { mode: 0o700 });
      const transport = vi.fn<EditorialPlannerTransport>(async () =>
        JSON.stringify({ action: 'ready', message: 'ok' }),
      );
      await expect(
        editCodeWithCodex(temporary, temporary, [], {
          timeoutMs,
          environment: { PATH: bin },
          transport,
        }),
      ).rejects.toThrow('timeout');
      expect(transport).not.toHaveBeenCalled();
    },
  );
  it.each([
    'src/pages/guide.astro',
    'src/styles/pages/photo.css',
    'public/new-photo.webp',
    'tests/e2e/photo.spec.ts',
  ])('allows website files: %s', (file) => expect(codePath(file)).toBe(file));
  it.each([
    '../src/a.ts',
    '/src/a.ts',
    'src/../package.json',
    'src//a.ts',
    'src/a\\b.ts',
    'src/.env',
    'src/key.pem',
    'package.json',
    'pnpm-lock.yaml',
    'convex/game.ts',
    '.github/workflows/ci.yml',
    'scripts/email-editor/core.ts',
    'tests/unit/email-editor-code.test.ts',
    'tests/fixtures/editorial-workspace.ts',
    'src/a\n.ts',
    'src/' + 'a'.repeat(241),
  ])('rejects protected or ambiguous paths: %s', (file) => expect(() => codePath(file)).toThrow());
  it('validates complete manifests, deletions, limits and result shape', () => {
    expect(parseCodePlan(plan)).toEqual(plan);
    expect(
      parseCodePlan({
        ...plan,
        files: [{ path: 'public/old.jpg', before: base, after: null, bytes: 0 }],
      }).files[0]?.after,
    ).toBeNull();
    for (const input of [
      { ...plan, files: [] },
      { ...plan, files: [...plan.files, ...plan.files] },
      { ...plan, action: 'clarify' },
      { ...plan, extra: true },
      { ...plan, files: [{ path: 'src/a.ts', before: null, after: null, bytes: 0 }] },
      { ...plan, files: [{ path: 'src/a.ts', before: base, after: null, bytes: 1 }] },
      {
        ...plan,
        files: [{ path: 'src/a.ts', before: base, after: 'b'.repeat(64), bytes: 9 * 1024 * 1024 }],
      },
      { ...plan, files: [{ ...plan.files[0], unexpected: 1 }] },
    ])
      expect(() => parseCodePlan(input)).toThrow();
    expect(() => parseCodeResult({ action: 'ready', message: 'x'.repeat(2001) })).toThrow();
    expect(() =>
      parseCodeResult({ action: 'ready', message: `APROBAR ${'a'.repeat(32)}` }),
    ).toThrow('private');
    expect(() =>
      parseCodeResult({
        action: 'ready',
        message: 'https://example.vercel.app/?_vercel_share=private',
      }),
    ).toThrow('private');
    expect(() => parseCodeResult({ action: 'ready', message: 'ok', extra: true })).toThrow();
    expect(() =>
      parseCodePlan({
        ...plan,
        files: Array.from({ length: 41 }, (_, i) => ({
          path: `src/${i}.ts`,
          before: null,
          after: 'a'.repeat(64),
          bytes: 1,
        })),
      }),
    ).toThrow();
    expect(() =>
      parseCodePlan({
        ...plan,
        files: Array.from({ length: 5 }, (_, i) => ({
          path: `public/${i}.webp`,
          before: null,
          after: 'a'.repeat(64),
          bytes: 8 * 1024 * 1024,
        })),
      }),
    ).toThrow();
  });
  it('keeps approval commands and private Preview links out of the model conversation', () => {
    const input = `JARVIS: APROBAR ${'a'.repeat(32)} https://example.vercel.app/?_vercel_share=private_secret`;
    const result = codeConversation([input]).join('');
    expect(result).not.toContain('private_secret');
    expect(result).not.toContain('a'.repeat(32));
    expect(codeAgentPrompt(['Haz la foto más cuadrada.'])).toContain('EDITANDO');
  });
  it('uses the fixed model with real code tools and deny-by-default filesystem permissions', async () => {
    const bin = path.join(temporary, 'bin');
    await fs.mkdir(bin);
    await fs.writeFile(path.join(bin, 'codex'), 'fixture', { mode: 0o700 });
    const transport = vi.fn<EditorialPlannerTransport>(async () =>
      JSON.stringify({ action: 'ready', message: 'Ajuste de foto.' }),
    );
    await editCodeWithCodex(temporary, temporary, ['Foto cuadrada'], {
      environment: {
        PATH: bin,
        HOME: process.env.HOME,
        WEB_EDIT_IMAP_PASSWORD: 'must_not_leak',
        WEB_EDIT_CODEX_MODEL: 'gpt-6-luna',
      },
      transport,
    });
    const call = transport.mock.calls[0]?.[0];
    expect(call).toBeDefined();
    expect(call?.args).toContain('gpt-6-luna');
    expect(call?.args).not.toContain('--sandbox');
    expect(call?.args).not.toContain('danger-full-access');
    expect(call?.env).not.toHaveProperty('WEB_EDIT_IMAP_PASSWORD');
    expect(call?.env.TMPDIR).toBe(temporary);
    expect(call?.args).toContain('model_reasoning_effort="medium"');
    expect(await executable('codex', { PATH: bin })).toBe(path.join(bin, 'codex'));
    await expect(executable('missing', { PATH: bin })).rejects.toThrow();
    const permission = codePermissionArguments(
      '/work/tree',
      '/scratch/private',
      '/tools/codex',
    ).join(' ');
    expect(permission).toContain('":root"="deny"');
    expect(permission).toContain('"src"="write"');
    expect(permission).toContain('".git"="read"');
    expect(permission).toContain('network.enabled=false');
  });
  it('rejects mixed legacy and code state instead of ignoring its manifest', async () => {
    const h = await harness();
    await h.run();
    const p = (await h.store.read()).preparations[0];
    if (!p) throw new Error('Fixture');
    const { engine, ...withoutEngine } = p;
    expect(engine).toBe('code');
    expect(() => parsePreparation(withoutEngine)).toThrow('lacks');
    expect(() =>
      parsePreparation({
        ...p,
        decision: {
          action: 'ready',
          message: 'Mixed',
          changes: [{ fieldId: 'home.0.title', expectedValue: 'a', newValue: 'b' }],
        },
      }),
    ).toThrow('Mixed');
    expect(() =>
      parsePreparation({ ...p, codePlan: { action: 'blocked', message: 'Not ready', files: [] } }),
    ).toThrow('decision');
  });
});
