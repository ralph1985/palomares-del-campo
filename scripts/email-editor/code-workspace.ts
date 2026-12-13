import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { GitEditorialWorkspace } from './worktree.ts';
import type { EditorialPreparation } from './types.ts';
import { codeDigest, collectCodePlan, verifyCodePlan } from './code-files.ts';
import { editCodeWithCodex } from './code-agent.ts';
import { parseCodePlan, type CodePlan } from './code-plan.ts';
import { runValidationCommand } from './local-command.ts';
import * as v from './validation.ts';

export interface CodeWorkspace {
  base(): Promise<{ sha: string; digest: string }>;
  edit(preparation: EditorialPreparation, conversation: readonly string[]): Promise<CodePlan>;
  verify(preparation: EditorialPreparation): Promise<void>;
}
async function privateDirectory(directory: string) {
  await fs.mkdir(directory, { mode: 0o700 }).catch((e: unknown) => {
    if (!(e instanceof Error) || !('code' in e) || e.code !== 'EEXIST') throw e;
  });
  const info = await fs.lstat(directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077 ||
    (await fs.realpath(directory)) !== directory
  )
    throw new Error('Unsafe code workspace directory.');
}
async function readRecord(file: string): Promise<unknown> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.mode & 0o077 ||
      info.uid !== process.getuid?.() ||
      info.size > 64000
    )
      throw new Error('Unsafe code plan record.');
    const parsed: unknown = JSON.parse(await handle.readFile('utf8'));
    return parsed;
  } finally {
    await handle.close();
  }
}
async function saveRecord(file: string, value: unknown) {
  const handle = await fs.open(
    file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
  } finally {
    await handle.close();
  }
  const directory = await fs.open(
    path.dirname(file),
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export class GitCodeWorkspace extends GitEditorialWorkspace implements CodeWorkspace {
  constructor(
    repository: string,
    stateDirectory: string,
    environment: NodeJS.ProcessEnv = process.env,
    private readonly agent: typeof editCodeWithCodex = editCodeWithCodex,
  ) {
    super(repository, stateDirectory, environment);
  }
  async base() {
    const sha = await this.mainSha();
    return { sha, digest: codeDigest(sha) };
  }
  private async create(preparation: EditorialPreparation): Promise<string> {
    await this.assertRepository();
    if (
      preparation.engine !== 'code' ||
      preparation.snapshotDigest !== codeDigest(preparation.baseSha)
    )
      throw new Error('Invalid code preparation base.');
    const root = path.join(this.stateDirectory, 'worktrees');
    await privateDirectory(root);
    await privateDirectory(path.join(root, preparation.id));
    const tree = this.pathFor(preparation);
    const blocks = (await this.git(['worktree', 'list', '--porcelain'])).split('\n\n');
    const occupied = blocks.find((block) =>
      block.split('\n').includes(`branch refs/heads/${preparation.branch}`),
    );
    if (occupied && !occupied.split('\n').includes(`worktree ${tree}`))
      throw new Error('Code branch is occupied.');
    if (!occupied) {
      if ((await this.git(['branch', '--list', preparation.branch])).trim())
        throw new Error('Code branch already exists.');
      await this.git(
        ['worktree', 'add', '-b', preparation.branch, tree, preparation.baseSha],
        this.repository,
        true,
      );
    }
    if (
      (await fs.realpath(tree)) !== tree ||
      (await this.git(['rev-parse', 'HEAD'], tree)).trim() !== preparation.baseSha ||
      (await this.git(['branch', '--show-current'], tree)).trim() !== preparation.branch
    )
      throw new Error('Code worktree changed.');
    return tree;
  }
  async edit(
    preparation: EditorialPreparation,
    conversation: readonly string[],
  ): Promise<CodePlan> {
    const tree = await this.create(preparation);
    const records = path.join(this.stateDirectory, 'code-runs');
    await privateDirectory(records);
    const record = path.join(records, `${preparation.id}.json`);
    const identity = {
      id: preparation.id,
      baseSha: preparation.baseSha,
      sourceMessageId: preparation.sourceMessageId,
    };
    try {
      const stored = v.record(await readRecord(record));
      if (
        stored.id !== identity.id ||
        stored.baseSha !== identity.baseSha ||
        stored.sourceMessageId !== identity.sourceMessageId
      )
        throw new Error('Code plan identity changed.');
      const plan = parseCodePlan(stored.plan);
      await verifyCodePlan(tree, preparation.baseSha, plan, (args) => this.git(args, tree));
      return plan;
    } catch (e) {
      if (!(e instanceof Error) || !('code' in e) || e.code !== 'ENOENT') throw e;
    }
    // A crash before a completed record requires operator reconciliation, never rerunning an unknown edit.
    if ((await this.git(['status', '--porcelain', '--untracked-files=all'], tree)).trim())
      throw new Error('Code worktree is not pristine.');
    await saveRecord(path.join(records, `${preparation.id}.started`), identity);
    await runValidationCommand(
      'pnpm',
      ['install', '--frozen-lockfile', '--ignore-scripts'],
      tree,
      this.stateDirectory,
      this.environment,
    );
    const temporary = await fs.mkdtemp(path.join(records, `${preparation.id}-`));
    await fs.chmod(temporary, 0o700);
    const result = await this.agent(tree, temporary, conversation, {
      environment: this.environment,
    });
    if (
      (await this.git(['rev-parse', 'HEAD'], tree)).trim() !== preparation.baseSha ||
      (await this.git(['diff', '--cached', '--name-only'], tree)).trim()
    )
      throw new Error('Code agent changed Git metadata.');
    const plan = await collectCodePlan(tree, preparation.baseSha, result, (args) =>
      this.git(args, tree),
    );
    await this.git(['diff', '--check'], tree);
    await saveRecord(record, { ...identity, plan });
    return plan;
  }
  async verify(preparation: EditorialPreparation): Promise<void> {
    const tree = await this.create(preparation);
    if (!preparation.codePlan) throw new Error('Missing durable code plan.');
    await verifyCodePlan(tree, preparation.baseSha, preparation.codePlan, (args) =>
      this.git(args, tree),
    );
  }
}
