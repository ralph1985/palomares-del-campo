import { enqueue, getRequest, systemContext, update } from './core.ts';
import { StoreBusyError, type EditorStore } from './store.ts';
import { SharedWorktreeBusyError } from './worktree.ts';
import type { EditorialPreparation, EditorPolicy, WorkflowContext } from './types.ts';

export interface PublishedWorktreeCleaner {
  remove(preparation: EditorialPreparation, headSha: string): Promise<void>;
}

/** One durable cleanup per call, after approval, merge and confirmed production. */
export async function cleanupPublishedWorktree(
  store: EditorStore,
  policy: EditorPolicy,
  cleaner: PublishedWorktreeCleaner,
  context: WorkflowContext = systemContext,
): Promise<{ phase: 'idle' | 'removed' | 'retained' | 'deferred' }> {
  try {
    return await store.workerSession(() =>
      store.editingSession(() =>
        store.mailSession(async () => {
          const state = await store.read();
          const publication = state.publications.find(
            (p) =>
              p.phase === 'complete' && ['pending', 'removing'].includes(p.worktreeCleanup ?? ''),
          );
          if (!publication) return { phase: 'idle' };
          const preparation = state.preparations.find((p) => p.id === publication.preparationId);
          if (!preparation) throw new Error('Missing published preparation.');
          const checkpoint = async (phase: 'removing' | 'removed' | 'retained') =>
            store.transact((s) =>
              update(s, (draft) => {
                const p = draft.publications.find((p) => p.preparationId === preparation.id);
                if (!p || p.phase !== 'complete') throw new Error('Publication changed.');
                p.worktreeCleanup = phase;
                if (phase === 'retained')
                  enqueue(
                    draft,
                    getRequest(draft, p.requestId),
                    `El cambio ya está publicado. He conservado el worktree de ${preparation.id} porque no se pudo verificar su retirada segura. Revisa sus archivos y su registro Git antes de retirarlo.`,
                    context,
                    policy.adminAddress,
                  );
              }),
            );
          await checkpoint('removing');
          await store.backup();
          try {
            await cleaner.remove(preparation, publication.review.headSha);
          } catch (error) {
            if (error instanceof SharedWorktreeBusyError) return { phase: 'deferred' };
            await checkpoint('retained');
            return { phase: 'retained' };
          }
          await checkpoint('removed');
          return { phase: 'removed' };
        }),
      ),
    );
  } catch (error) {
    if (error instanceof StoreBusyError) return { phase: 'deferred' };
    throw error;
  }
}
