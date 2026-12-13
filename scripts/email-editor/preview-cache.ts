import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as v from './validation.ts';

function parse(input: unknown, deploymentId: string, origin: string) {
  const item = v.record(input);
  const url = new URL(v.string(item.url));
  const expected = new URL(origin);
  v.matching(url.searchParams.get('_vercel_share'), /^[a-zA-Z0-9._-]{8,512}$/);
  const expiresAt = v.integer(item.expiresAt, 1);
  if (
    item.deploymentId !== deploymentId ||
    url.origin !== expected.origin ||
    url.pathname !== '/' ||
    url.hash ||
    url.username ||
    url.password ||
    url.port ||
    !url.searchParams.get('_vercel_share') ||
    [...url.searchParams.keys()].length !== 1 ||
    [...url.searchParams.keys()].some((key) => key !== '_vercel_share')
  )
    throw new Error('Invalid private Preview cache.');
  return { deploymentId, url: url.href, expiresAt };
}
function filename(directory: string, id: string) {
  v.matching(id, /^dpl_[a-zA-Z0-9]+$/);
  return path.join(directory, `preview-access-${id}.json`);
}

export async function readPreviewCache(
  directory: string,
  id: string,
  origin: string,
  allowExpired = false,
): Promise<string | null> {
  let handle;
  try {
    handle = await fs.open(filename(directory, id), constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.uid !== process.getuid?.() ||
      info.nlink !== 1 ||
      info.mode & 0o077 ||
      info.size > 16000
    )
      throw new Error('Unsafe private Preview cache.');
    const raw: unknown = JSON.parse(await handle.readFile('utf8'));
    const cached = parse(raw, id, origin);
    return allowExpired || cached.expiresAt > Date.now() + 60000 ? cached.url : null;
  } finally {
    await handle.close();
  }
}

export async function savePreviewCache(
  directory: string,
  id: string,
  origin: string,
  url: string,
  expiresAt: number,
): Promise<void> {
  const cached = parse({ deploymentId: id, url, expiresAt }, id, origin);
  const info = await fs.lstat(directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077
  )
    throw new Error('Unsafe private cache directory.');
  const temporary = path.join(directory, `preview-cache-${randomUUID()}.tmp`);
  const handle = await fs.open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(JSON.stringify(cached));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temporary, filename(directory, id));
}
