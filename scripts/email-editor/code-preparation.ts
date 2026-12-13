import {
  getRequest,
  requireIdleWorker,
  requireInput,
  systemContext,
  transition,
  enqueue,
  update,
} from './core.ts';
import { parsePolicy } from './schema.ts';
import { blockRequest, markChecking, queueRequest, startEditing } from './workflow.ts';
import type { EditorStore } from './store.ts';
import type { EditorialPreparation, EditorPolicy, EditorState, WorkflowContext } from './types.ts';
import { preparationConversation, prepareEmailRequest } from './preparation.ts';
import { planEditorialChange } from './editorial-planner.ts';
import { unreadableReplyMessage } from './messages.ts';
import { parseCodePlan } from './code-plan.ts';
import { GitCodeWorkspace, type CodeWorkspace } from './code-workspace.ts';
import { SharedWorktreeBusyError } from './worktree.ts';

export function codeConversation(lines: readonly string[]): string[] {
  return lines.map((line) =>
    line
      .replace(/APROBAR [a-f0-9]{32}/g, '[aprobación omitida]')
      .replace(/https:\/\/[^\s]+_vercel_share=[^\s]+/g, '[enlace privado omitido]'),
  );
}
function attempt(state: EditorState, id: string): EditorialPreparation {
  const found = state.preparations.find((p) => p.id === id);
  if (!found) throw new Error('Missing code preparation.');
  return found;
}
function supersede(state: EditorState, id: string, context: WorkflowContext): EditorState | null {
  const p = attempt(state, id);
  const r = getRequest(state, p.requestId);
  if (r.messages.at(-1)?.messageId === p.sourceMessageId && r.status === 'editing') return null;
  return update(state, (d) => {
    attempt(d, id).status = 'superseded';
    const target = getRequest(d, p.requestId);
    if (target.status === 'editing') transition(target, 'received', 'code-input-changed', context);
  });
}

export async function prepareCodeRequest(
  store: EditorStore,
  id: string,
  rawPolicy: EditorPolicy,
  workspace: CodeWorkspace,
  context: WorkflowContext = systemContext,
): Promise<{ preparationId: string | null; status: EditorialPreparation['status'] | 'deferred' }> {
  const policy = parsePolicy(rawPolicy);
  return store.editingSession(async () => {
    let state = await store.read();
    const request = getRequest(state, id);
    const input = request.messages.at(-1);
    if (!input || !policy.allowedSenders.includes(request.participant))
      throw new Error('Unauthorized code request.');
    let p = state.preparations.find(
      (p) =>
        p.requestId === id && p.sourceMessageId === input.messageId && p.status !== 'superseded',
    );
    if (p && p.engine !== 'code')
      throw new Error('Legacy preparation must keep its original engine.');
    if (p && !['planning', 'planned'].includes(p.status))
      return { preparationId: p.id, status: p.status };
    if (!p) {
      if (!['received', 'queued'].includes(request.status))
        throw new Error('Code request is not ready.');
      requireIdleWorker(state, id);
      let base: Awaited<ReturnType<CodeWorkspace['base']>>;
      try {
        base = await workspace.base();
      } catch (e) {
        if (e instanceof SharedWorktreeBusyError)
          return { preparationId: null, status: 'deferred' };
        await store.transact((s) =>
          getRequest(s, id).messages.at(-1)?.messageId !== input.messageId
            ? s
            : blockRequest(s, id, 'code-base-unavailable', policy, context),
        );
        return { preparationId: null, status: 'failed' };
      }
      const preparationId = context.id();
      state = await store.transact((s) => {
        requireInput(getRequest(s, id), input.messageId);
        let next = s;
        if (getRequest(next, id).status === 'received') next = queueRequest(next, id, context);
        next = startEditing(next, id, context);
        return update(next, (d) => {
          d.preparations.push({
            id: preparationId,
            engine: 'code',
            codePlan: null,
            requestId: id,
            sourceMessageId: input.messageId,
            baseSha: base.sha,
            snapshotDigest: base.digest,
            branch: `automation/web-edit-${preparationId}`,
            status: 'planning',
            decision: null,
          });
        });
      });
      p = attempt(state, preparationId);
    }
    const preparationId = p.id;
    try {
      state = await store.transact((s) => supersede(s, preparationId, context) ?? s);
      p = attempt(state, preparationId);
      if (p.status === 'planning') {
        const plan = parseCodePlan(
          input.newText?.trim()
            ? await workspace.edit(
                p,
                codeConversation(preparationConversation(state, getRequest(state, id))),
              )
            : { action: 'clarify', message: unreadableReplyMessage, files: [] },
        );
        state = await store.transact((s) => {
          const stale = supersede(s, preparationId, context);
          if (stale) return stale;
          let next = update(s, (d) => {
            const target = attempt(d, preparationId);
            target.codePlan = plan;
            target.status =
              plan.action === 'ready'
                ? 'planned'
                : plan.action === 'clarify'
                  ? 'clarified'
                  : 'blocked';
          });
          if (plan.action === 'clarify')
            next = update(next, (d) => {
              const target = getRequest(d, id);
              transition(target, 'clarifying', 'code-clarification-needed', context);
              enqueue(d, target, plan.message, context);
            });
          if (plan.action === 'blocked')
            next = blockRequest(next, id, 'code-out-of-scope', policy, context);
          return next;
        });
        p = attempt(state, preparationId);
      }
      if (p.status === 'planned') {
        await workspace.verify(p);
        state = await store.transact((s) => {
          const stale = supersede(s, preparationId, context);
          if (stale) return stale;
          const checked = markChecking(s, id, input.messageId, context);
          return update(checked, (d) => {
            attempt(d, preparationId).status = 'prepared';
          });
        });
      }
    } catch (e) {
      if (e instanceof SharedWorktreeBusyError) return { preparationId, status: 'deferred' };
      state = await store.transact((s) => {
        const stale = supersede(s, preparationId, context);
        if (stale) return stale;
        return blockRequest(
          update(s, (d) => {
            attempt(d, preparationId).status = 'failed';
          }),
          id,
          'code-preparation-failed',
          policy,
          context,
        );
      });
    }
    return { preparationId, status: attempt(state, preparationId).status };
  });
}

/** Old durable attempts retain their renderer; all new instructions use the code agent. */
export async function prepareWebsiteRequest(
  store: EditorStore,
  id: string,
  policy: EditorPolicy,
  workspace: GitCodeWorkspace,
  context: WorkflowContext = systemContext,
) {
  const state = await store.read();
  const request = getRequest(state, id);
  const existing = state.preparations.find(
    (p) =>
      p.requestId === id &&
      p.sourceMessageId === request.messages.at(-1)?.messageId &&
      p.status !== 'superseded',
  );
  return existing && existing.engine !== 'code'
    ? prepareEmailRequest(
        store,
        id,
        policy,
        workspace,
        (snapshot, conversation) => planEditorialChange(snapshot, conversation),
        context,
      )
    : prepareCodeRequest(store, id, policy, workspace, context);
}
