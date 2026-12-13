import fs from 'node:fs/promises';
import path from 'node:path';
import { GitDeliveryWorkspace } from './delivery-worktree.ts';
import { DeliveryRejectedError } from './delivery.ts';
import { SharedWorktreeBusyError } from './worktree.ts';
import { codeDigest, verifyCodePlan } from './code-files.ts';
import { parseCodePlan } from './code-plan.ts';
import { runIsolatedValidation } from './code-sandbox.ts';
import { sha } from './validation.ts';
import type { EditorialPreparation } from './types.ts';

export class GitCodeDeliveryWorkspace extends GitDeliveryWorkspace {
  override async validate(preparation: EditorialPreparation): Promise<string> {
    if (preparation.engine !== 'code') return super.validate(preparation);
    try {
      const tree = await this.assertTree(preparation);
      if (
        preparation.snapshotDigest !== codeDigest(preparation.baseSha) ||
        (await this.git(['rev-parse', 'HEAD'], tree)).trim() !== preparation.baseSha ||
        !preparation.codePlan
      )
        throw new Error('Code delivery base changed.');
      const plan = parseCodePlan(preparation.codePlan);
      if (plan.action !== 'ready') throw new Error('Code is not ready.');
      const verify = () =>
        verifyCodePlan(tree, preparation.baseSha, plan, (args) => this.git(args, tree));
      await verify();
      const parent = path.join(this.stateDirectory, 'validation-logs');
      await fs.mkdir(parent, { mode: 0o700 }).catch((e: unknown) => {
        if (!(e instanceof Error) || !('code' in e) || e.code !== 'EEXIST') throw e;
      });
      const temporary = await fs.mkdtemp(path.join(parent, 'code-'));
      await fs.chmod(temporary, 0o700);
      for (const command of [
        'format:check',
        'typecheck',
        'lint',
        'test:coverage',
        'test:e2e',
        'build',
        'check:seo',
      ]) {
        await runIsolatedValidation(
          tree,
          temporary,
          this.stateDirectory,
          'pnpm',
          [command],
          this.environment,
        );
        await verify();
      }
      await this.git(['add', '--', ...plan.files.map((file) => file.path)], tree);
      await this.git(['diff', '--cached', '--check'], tree);
      await verify();
      return sha((await this.git(['write-tree'], tree)).trim());
    } catch (e) {
      if (e instanceof SharedWorktreeBusyError) throw e;
      throw new DeliveryRejectedError('Isolated code validation failed.', { cause: e });
    }
  }
}
