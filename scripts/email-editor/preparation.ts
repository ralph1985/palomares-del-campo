import {
  getRequest,
  requireIdleWorker,
  requireInput,
  systemContext,
  transition,
  enqueue,
  update,
} from './core.ts';
import {
  editorialSnapshot,
  parseEditorialDecision,
  prepareEditorialDraft,
  type EditorialDecision,
  type EditorialSnapshot,
  type EditorialSources,
} from './editorial.ts';
import { parsePolicy } from './schema.ts';
import { blockRequest, markChecking, queueRequest, startEditing } from './workflow.ts';
import type { EditorStore } from './store.ts';
import type {
  EditRequest,
  EditorialPreparation,
  EditorPolicy,
  EditorState,
  WorkflowContext,
} from './types.ts';
import { unreadableReplyMessage } from './messages.ts';
import { SharedWorktreeBusyError } from './worktree.ts';

export interface EditorialWorkspace {
  main(): Promise<{ sha: string; sources: EditorialSources }>;
  sourcesAt(sha: string): Promise<EditorialSources>;
  apply(preparation: EditorialPreparation, sources: EditorialSources): Promise<void>;
}
export type EditorialPlanner = (
  snapshot: EditorialSnapshot,
  conversation: string[],
) => Promise<EditorialDecision>;

export function preparationConversation(state: EditorState, request: EditRequest): string[] {
  return request.messages.flatMap((message) => [
    ...(message.newText?.trim() ? [`Cliente: ${message.newText}`] : []),
    ...state.outbox
      .filter(
        (outgoing) =>
          outgoing.requestId === request.id &&
          outgoing.status !== 'cancelled' &&
          outgoing.audience === 'participant' &&
          outgoing.inReplyTo === message.messageId,
      )
      .map((outgoing) => `JARVIS: ${outgoing.text}`),
  ]);
}

function attempt(state: EditorState, id: string): EditorialPreparation {
  const found = state.preparations.find((item) => item.id === id);
  if (!found) throw new Error('Missing editorial preparation.');
  return found;
}

function supersedeIfNeeded(
  state: EditorState,
  id: string,
  context: WorkflowContext,
): EditorState | null {
  const preparation = attempt(state, id);
  const request = getRequest(state, preparation.requestId);
  if (
    request.messages.at(-1)?.messageId === preparation.sourceMessageId &&
    request.status === 'editing'
  )
    return null;
  return update(state, (draft) => {
    attempt(draft, id).status = 'superseded';
    const target = getRequest(draft, preparation.requestId);
    if (target.status === 'editing')
      transition(target, 'received', 'editorial-input-changed', context);
  });
}

/** Local preparation only: no SMTP, push, PR, Preview or publication. */
export async function prepareEmailRequest(
  store: EditorStore,
  requestId: string,
  rawPolicy: EditorPolicy,
  workspace: EditorialWorkspace,
  planner: EditorialPlanner,
  context: WorkflowContext = systemContext,
): Promise<{ preparationId: string | null; status: EditorialPreparation['status'] | 'deferred' }> {
  const policy = parsePolicy(rawPolicy);
  return store.editingSession(async () => {
    let state = await store.read();
    const request = getRequest(state, requestId);
    if (!policy.allowedSenders.includes(request.participant))
      throw new Error('Participant is no longer authorized.');
    const input = request.messages.at(-1);
    if (!input) throw new Error('Missing input.');
    let preparation = state.preparations.find(
      (item) =>
        item.requestId === requestId &&
        item.sourceMessageId === input.messageId &&
        item.status !== 'superseded',
    );
    if (preparation && !['planning', 'planned'].includes(preparation.status)) {
      return { preparationId: preparation.id, status: preparation.status };
    }
    if (!preparation) {
      if (!['received', 'queued'].includes(request.status))
        throw new Error('Request is not ready to prepare.');
      requireIdleWorker(state, requestId);
      let base: Awaited<ReturnType<EditorialWorkspace['main']>>;
      try {
        base = await workspace.main();
        editorialSnapshot(base.sources);
      } catch (error) {
        if (error instanceof SharedWorktreeBusyError)
          return { preparationId: null, status: 'deferred' };
        let changed = false;
        await store.transact((current) => {
          const target = getRequest(current, requestId);
          changed = target.messages.at(-1)?.messageId !== input.messageId;
          if (changed) return current;
          return blockRequest(current, requestId, 'editorial-base-unavailable', policy, context);
        });
        return { preparationId: null, status: changed ? 'superseded' : 'failed' };
      }
      const snapshot = editorialSnapshot(base.sources);
      const id = context.id();
      state = await store.transact((current) => {
        requireInput(getRequest(current, requestId), input.messageId);
        let next = current;
        if (getRequest(next, requestId).status === 'received')
          next = queueRequest(next, requestId, context);
        next = startEditing(next, requestId, context);
        return update(next, (draft) => {
          draft.preparations.push({
            id,
            requestId,
            sourceMessageId: input.messageId,
            baseSha: base.sha,
            snapshotDigest: snapshot.digest,
            branch: `automation/web-edit-${id}`,
            status: 'planning',
            decision: null,
          });
        });
      });
      preparation = attempt(state, id);
    }
    const id = preparation.id;
    try {
      state = await store.transact((current) => supersedeIfNeeded(current, id, context) ?? current);
      preparation = attempt(state, id);
      if (preparation.status === 'superseded') return { preparationId: id, status: 'superseded' };
      const sources = await workspace.sourcesAt(preparation.baseSha);
      const snapshot = editorialSnapshot(sources);
      if (snapshot.digest !== preparation.snapshotDigest)
        throw new Error('Preparation snapshot changed.');
      if (preparation.status === 'planning') {
        const decision = input.newText?.trim()
          ? await planner(snapshot, preparationConversation(state, getRequest(state, requestId)))
          : { action: 'clarify', message: unreadableReplyMessage, changes: [] };
        // Validate the whole decision before persisting, even for injected/test planners.
        const parsed = parseEditorialDecision(decision);
        if (parsed.action === 'ready') prepareEditorialDraft(snapshot, sources, parsed);
        state = await store.transact((current) => {
          const superseded = supersedeIfNeeded(current, id, context);
          if (superseded) return superseded;
          let next = update(current, (draft) => {
            const target = attempt(draft, id);
            target.status =
              parsed.action === 'ready'
                ? 'planned'
                : parsed.action === 'clarify'
                  ? 'clarified'
                  : 'blocked';
            target.decision = parsed;
          });
          if (parsed.action === 'clarify') {
            next = update(next, (draft) => {
              const target = getRequest(draft, requestId);
              transition(target, 'clarifying', 'editorial-clarification-needed', context);
              enqueue(draft, target, parsed.message, context);
            });
          } else if (parsed.action === 'blocked') {
            next = blockRequest(next, requestId, 'editorial-out-of-scope', policy, context);
          }
          return next;
        });
        preparation = attempt(state, id);
      }
      if (preparation.status === 'planned') {
        // Reload the input immediately before the filesystem operation.
        state = await store.transact(
          (current) => supersedeIfNeeded(current, id, context) ?? current,
        );
        preparation = attempt(state, id);
        if (preparation.status !== 'superseded') {
          const draft = prepareEditorialDraft(snapshot, sources, preparation.decision);
          await workspace.apply(preparation, draft.sources);
          state = await store.transact((current) => {
            const superseded = supersedeIfNeeded(current, id, context);
            if (superseded) return superseded;
            const next = markChecking(current, requestId, input.messageId, context);
            return update(next, (draft) => {
              attempt(draft, id).status = 'prepared';
            });
          });
          preparation = attempt(state, id);
        }
      }
    } catch (error) {
      if (error instanceof SharedWorktreeBusyError) return { preparationId: id, status: 'planned' };
      state = await store.transact((current) => {
        const superseded = supersedeIfNeeded(current, id, context);
        if (superseded) return superseded;
        const next = update(current, (draft) => {
          attempt(draft, id).status = 'failed';
        });
        return blockRequest(next, requestId, 'editorial-preparation-failed', policy, context);
      });
      preparation = attempt(state, id);
    }
    return { preparationId: id, status: preparation.status };
  });
}
