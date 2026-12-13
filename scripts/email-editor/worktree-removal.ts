import fs from 'node:fs/promises';
import path from 'node:path';
import { GitDeliveryWorkspace } from './delivery-worktree.ts';
import type { PublishedWorktreeCleaner } from './worktree-cleanup.ts';
import type { EditorialPreparation } from './types.ts';
import { sha } from './validation.ts';

/** Only the registered, unchanged automation worktree is removable. Branches remain intact. */
export class GitPublishedWorktreeCleaner
  extends GitDeliveryWorkspace
  implements PublishedWorktreeCleaner
{
  async remove(preparation: EditorialPreparation, headSha: string): Promise<void> {
    sha(headSha);
    await this.assertRepository();
    const tree = this.pathFor(preparation);
    const blocks = (await this.git(['worktree', 'list', '--porcelain'])).split('\n\n');
    const registered = blocks.find((block) => block.split('\n').includes(`worktree ${tree}`));
    const occupied = blocks.find((block) =>
      block.split('\n').includes(`branch refs/heads/${preparation.branch}`),
    );
    if (occupied && occupied !== registered)
      throw new Error('Published branch occupies another worktree.');
    const info = await fs.lstat(tree).catch((e: unknown) => {
      if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return null;
      throw e;
    });
    if (!info && !registered) return; // Reconcile removal completed before its checkpoint.
    if (
      !info?.isDirectory() ||
      info.isSymbolicLink() ||
      !registered ||
      registered !== occupied ||
      !registered.split('\n').includes(`HEAD ${headSha}`) ||
      registered.split('\n').some((line) => /^(locked|prunable)(?: |$)/.test(line))
    )
      throw new Error('Published worktree no longer matches its record.');
    await this.assertTree(preparation);
    const common = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
    if (
      (await this.git(common, tree)).trim() !== (await this.git(common)).trim() ||
      (await this.git(['rev-parse', 'HEAD'], tree)).trim() !== headSha ||
      (await this.git(['status', '--porcelain', '--untracked-files=all'], tree)).trim()
    )
      throw new Error('Published worktree contains changes.');
    const generated = new Set([
      'node_modules/',
      '.astro/',
      'dist/',
      'coverage/',
      'test-results/',
      'playwright-report/',
    ]);
    const ignored = (
      await this.git(
        ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
        tree,
      )
    )
      .split('\0')
      .filter(Boolean);
    if (ignored.some((name) => !generated.has(name)))
      throw new Error('Worktree contains unknown ignored files.');
    const parent = path.dirname(tree);
    if ((await fs.realpath(parent)) !== parent) throw new Error('Unsafe worktree parent.');
    await this.git(['worktree', 'remove', '--', tree], this.repository, true);
  }
}
