import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { format } from 'prettier';
import { codePath, parseCodePlan, type CodePlan, type CodeResult } from './code-plan.ts';
import * as v from './validation.ts';

export type CodeGit = (args: string[]) => Promise<string>;
export const codeDigest = (sha: string) =>
  createHash('sha256')
    .update(`code-v1:${v.sha(sha)}`)
    .digest('hex');
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function content(tree: string, file: string): Promise<Buffer | null> {
  const location = path.join(tree, codePath(file));
  if ((await fs.realpath(path.dirname(location))) !== path.dirname(location))
    throw new Error('Symlinked code directory.');
  let handle;
  try {
    handle = await fs.open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return null;
    throw e;
  }
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.uid !== process.getuid?.() ||
      info.nlink !== 1 ||
      info.mode & 0o111 ||
      info.size > 8 * 1024 * 1024
    )
      throw new Error('Unsafe code file.');
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
export async function changedCodeNames(git: CodeGit, base: string): Promise<string[]> {
  v.sha(base);
  const tracked = (await git(['diff', '--name-only', '--no-renames', '-z', base, '--'])).split(
    '\0',
  );
  const untracked = (
    await git(['ls-files', '--others', '-z', '--', 'src', 'public', 'tests'])
  ).split('\0');
  const other = (await git(['ls-files', '--others', '--exclude-standard', '-z'])).split('\0');
  const names = [...new Set([...tracked, ...untracked, ...other].filter(Boolean))].sort();
  if (names.length > 40) throw new Error('Code edit is too large.');
  return names.map(codePath);
}
async function original(git: CodeGit, base: string, file: string): Promise<string | null> {
  const entry = (await git(['ls-tree', base, '--', file])).trim();
  if (!entry) return null;
  const match = /^100644 blob ([a-f0-9]{40})\t/.exec(entry);
  if (!match) throw new Error('Unsupported original code mode.');
  return v.sha(match[1]);
}
async function formatted(file: string, bytes: Buffer): Promise<Buffer> {
  const parser: Record<string, string> = {
    '.astro': 'astro',
    '.ts': 'typescript',
    '.js': 'babel',
    '.mjs': 'babel',
    '.css': 'css',
    '.json': 'json',
    '.md': 'markdown',
    '.html': 'html',
  };
  const selected = parser[path.extname(file)];
  if (!selected) return bytes;
  const text = bytes.toString('utf8');
  if (bytes.length > 1024 * 1024 || !Buffer.from(text).equals(bytes) || text.includes('\0'))
    throw new Error('Invalid code text.');
  return Buffer.from(
    await format(text, {
      parser: selected,
      plugins: selected === 'astro' ? [new URL(import.meta.resolve('prettier-plugin-astro'))] : [],
      printWidth: 100,
      singleQuote: true,
      trailingComma: 'all',
      semi: true,
      tabWidth: 2,
    }),
  );
}
export async function collectCodePlan(
  tree: string,
  base: string,
  result: CodeResult,
  git: CodeGit,
): Promise<CodePlan> {
  const names = await changedCodeNames(git, base);
  if (result.action !== 'ready' && names.length)
    throw new Error('A clarification cannot leave code edits.');
  const files = [];
  for (const file of names) {
    const before = await original(git, base, file);
    let bytes = await content(tree, file);
    if (bytes) {
      const next = await formatted(file, bytes);
      if (!next.equals(bytes)) {
        const location = path.join(tree, file);
        const temporary = path.join(path.dirname(location), `.email-code-${randomUUID()}.tmp`);
        const handle = await fs.open(
          temporary,
          constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
          0o600,
        );
        try {
          await handle.writeFile(next);
          await handle.sync();
        } finally {
          await handle.close();
        }
        const current = await content(tree, file);
        if (!current?.equals(bytes)) throw new Error('Code changed while formatting.');
        await fs.rename(temporary, location);
        bytes = next;
      }
    }
    files.push({
      path: file,
      before,
      after: bytes ? digest(bytes) : null,
      bytes: bytes?.length ?? 0,
    });
  }
  const actual = await changedCodeNames(git, base);
  return parseCodePlan({ ...result, files: files.filter((file) => actual.includes(file.path)) });
}
export async function verifyCodePlan(
  tree: string,
  base: string,
  input: CodePlan,
  git: CodeGit,
): Promise<void> {
  const plan = parseCodePlan(input);
  const names = await changedCodeNames(git, base);
  if (
    names.length !== plan.files.length ||
    names.some((name) => !plan.files.some((file) => file.path === name))
  )
    throw new Error('Code diff changed after preparation.');
  for (const file of plan.files) {
    const bytes = await content(tree, file.path);
    if (
      (await original(git, base, file.path)) !== file.before ||
      (bytes ? digest(bytes) : null) !== file.after ||
      (bytes?.length ?? 0) !== file.bytes
    )
      throw new Error('Code file changed after preparation.');
  }
}
