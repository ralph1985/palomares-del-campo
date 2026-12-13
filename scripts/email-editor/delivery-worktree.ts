import fs from 'node:fs/promises';
import { format } from 'prettier';
import { GitEditorialWorkspace, SharedWorktreeBusyError } from './worktree.ts';
import { DeliveryRejectedError, type DeliveryWorkspace } from './delivery.ts';
import { editorialFiles, editorialSnapshot, prepareEditorialDraft } from './editorial.ts';
import type { EditorialPreparation } from './types.ts';
import { runValidationCommand } from './local-command.ts';
import { sha } from './validation.ts';

const repositoryUrl = 'https://github.com/ralph1985/palomares-del-campo.git';
const commitTitle = (preparation: EditorialPreparation) =>
  `feat(${preparation.engine === 'code' ? 'web' : 'content'}): web edit ${preparation.id}`;

export class GitDeliveryWorkspace extends GitEditorialWorkspace implements DeliveryWorkspace {
  constructor(
    repository: string,
    stateDirectory: string,
    environment: NodeJS.ProcessEnv = process.env,
    private readonly expectedOrigin = repositoryUrl,
  ) {
    super(repository, stateDirectory, environment);
  }
  private async expected(preparation: EditorialPreparation) {
    const base = await this.sourcesAt(preparation.baseSha);
    const draft = prepareEditorialDraft(editorialSnapshot(base), base, preparation.decision);
    if (editorialSnapshot(base).digest !== preparation.snapshotDigest)
      throw new DeliveryRejectedError('Invalid preparation base.');
    const formatted = { ...draft.sources };
    for (const file of draft.changedFiles)
      formatted[file] = await format(formatted[file], {
        parser: file.endsWith('.astro') ? 'astro' : 'typescript',
        plugins: file.endsWith('.astro')
          ? [new URL(import.meta.resolve('prettier-plugin-astro'))]
          : [],
        printWidth: 100,
        singleQuote: true,
        trailingComma: 'all',
        semi: true,
        tabWidth: 2,
      });
    return { ...draft, formatted };
  }

  protected async assertTree(preparation: EditorialPreparation): Promise<string> {
    await this.assertRepository();
    const tree = this.pathFor(preparation);
    if (
      (await fs.realpath(tree)) !== tree ||
      (await this.git(['branch', '--show-current'], tree)).trim() !== preparation.branch
    )
      throw new DeliveryRejectedError('Wrong worktree.');
    const origin = (await this.git(['remote', 'get-url', 'origin'], tree)).trim();
    if (
      origin !== this.expectedOrigin &&
      !(
        this.expectedOrigin === repositoryUrl &&
        origin === 'git@github.com:ralph1985/palomares-del-campo.git'
      )
    )
      throw new DeliveryRejectedError('Wrong remote.');
    if (
      (await fs.readdir(tree)).some(
        (name) => /^\.env(?:\.|$)/.test(name) && !name.endsWith('.example'),
      )
    )
      throw new DeliveryRejectedError('Environment files are not allowed in delivery worktrees.');
    return tree;
  }

  async validate(preparation: EditorialPreparation): Promise<string> {
    try {
      const tree = await this.assertTree(preparation);
      if ((await this.git(['rev-parse', 'HEAD'], tree)).trim() !== preparation.baseSha)
        throw new Error('Unexpected HEAD before validation.');
      const draft = await this.expected(preparation);
      const status = (
        await this.git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], tree)
      )
        .split('\0')
        .filter(Boolean);
      if (
        status.some(
          (entry) =>
            ![' M ', 'M  ', 'MM '].some((prefix) => entry.startsWith(prefix)) ||
            !draft.changedFiles.some((file) => file === entry.slice(3)),
        )
      )
        throw new Error('Unexpected changes before validation.');
      for (const file of editorialFiles) {
        const text = await this.readSource(tree, file);
        if (text !== draft.sources[file] && text !== draft.formatted[file])
          throw new Error('Draft has changed.');
      }
      await runValidationCommand(
        'pnpm',
        ['install', '--frozen-lockfile', '--ignore-scripts'],
        tree,
        this.stateDirectory,
        this.environment,
      );
      await runValidationCommand(
        'pnpm',
        ['exec', 'prettier', '--write', ...draft.changedFiles],
        tree,
        this.stateDirectory,
        this.environment,
      );
      for (const command of [
        'format:check',
        'typecheck',
        'lint',
        'test:coverage',
        'test:e2e',
        'build',
        'check:seo',
      ]) {
        await runValidationCommand('pnpm', [command], tree, this.stateDirectory, this.environment);
      }
      for (const file of editorialFiles)
        if ((await this.readSource(tree, file)) !== draft.formatted[file])
          throw new Error('Unexpected source mutation during validation.');
      const changed = (await this.git(['diff', '--name-only', preparation.baseSha, '--'], tree))
        .trim()
        .split('\n')
        .filter(Boolean);
      if (
        changed.length !== draft.changedFiles.length ||
        changed.some((file) => !draft.changedFiles.some((item) => item === file))
      )
        throw new Error('Validation changed unrelated files.');
      if ((await this.git(['ls-files', '--others', '--exclude-standard'], tree)).trim())
        throw new Error('Validation left unrelated files.');
      await this.git(['add', '--', ...draft.changedFiles], tree);
      await this.git(['diff', '--cached', '--check'], tree);
      return sha((await this.git(['write-tree'], tree)).trim());
    } catch (error) {
      if (error instanceof SharedWorktreeBusyError) throw error;
      throw new DeliveryRejectedError('Local validation failed.', { cause: error });
    }
  }

  async commit(preparation: EditorialPreparation, treeSha: string): Promise<string> {
    sha(treeSha);
    const tree = await this.assertTree(preparation);
    const head = sha((await this.git(['rev-parse', 'HEAD'], tree)).trim());
    if (
      (await this.git(['write-tree'], tree)).trim() !== treeSha ||
      (await this.git(['diff', '--name-only'], tree)).trim()
    )
      throw new DeliveryRejectedError('Validated index changed.');
    if (head === preparation.baseSha) {
      await this.git(['commit', '-m', commitTitle(preparation)], tree, true);
    }
    const fields = (await this.git(['show', '-s', '--format=%H%n%P%n%T%n%s', 'HEAD'], tree))
      .trim()
      .split('\n');
    if (
      fields[1] !== preparation.baseSha ||
      fields[2] !== treeSha ||
      fields[3] !== commitTitle(preparation) ||
      (await this.git(['status', '--porcelain'], tree)).trim()
    )
      throw new DeliveryRejectedError('Commit differs from validated tree.');
    return sha(fields[0]);
  }

  async push(preparation: EditorialPreparation, headSha: string): Promise<void> {
    sha(headSha);
    const tree = await this.assertTree(preparation);
    if (
      (await this.git(['rev-parse', 'HEAD'], tree)).trim() !== headSha ||
      (await this.git(['status', '--porcelain'], tree)).trim()
    )
      throw new DeliveryRejectedError('Worktree changed before push.');
    const remote = (
      await this.git(['ls-remote', '--heads', 'origin', `refs/heads/${preparation.branch}`], tree)
    ).trim();
    if (remote) {
      if (remote.split(/\s/)[0] !== headSha)
        throw new DeliveryRejectedError('Remote branch differs.');
      return;
    }
    await this.git(['push', 'origin', `${headSha}:refs/heads/${preparation.branch}`], tree, true);
  }
}
