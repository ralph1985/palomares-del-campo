import * as v from './validation.ts';

export interface CodeFile {
  path: string;
  before: string | null;
  after: string | null;
  bytes: number;
}
export interface CodeResult {
  action: 'ready' | 'clarify' | 'blocked';
  message: string;
}
export interface CodePlan extends CodeResult {
  files: CodeFile[];
}

/** Website code is editable; the automation, dependencies and infrastructure are operator-owned. */
export function codePath(input: unknown): string {
  const file = v.nonempty(input);
  const parts = file.split('/');
  if (
    file.length > 240 ||
    [...file].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
    file.includes('\\') ||
    !['src', 'public', 'tests'].includes(parts[0] ?? '') ||
    parts.length < 2 ||
    parts.some((part) => !part || part.startsWith('.')) ||
    /(?:^|\/)email-editor[^/]*(?:\/|$)/.test(file) ||
    file.startsWith('tests/fixtures/editorial-') ||
    /\.(?:pem|key|p12|pfx|env)$/i.test(file)
  )
    throw new Error('Code edit touches a protected path.');
  return file;
}
export function parseCodeResult(input: unknown): CodeResult {
  const item = v.record(input);
  if (Object.keys(item).length !== 2) throw new Error('Invalid code result.');
  const message = v.nonempty(item.message);
  if (message.length > 2000) throw new Error('Code summary too long.');
  if (/APROBAR\s+[a-f0-9]{32}|_vercel_share=/i.test(message))
    throw new Error('Code summary contains private review data.');
  return { action: v.choice(item.action, ['ready', 'clarify', 'blocked']), message };
}
export function parseCodePlan(input: unknown): CodePlan {
  const item = v.record(input);
  if (Object.keys(item).length !== 3) throw new Error('Invalid code plan.');
  const result = parseCodeResult({ action: item.action, message: item.message });
  const files = v.list(item.files, (raw): CodeFile => {
    const file = v.record(raw);
    if (Object.keys(file).length !== 4) throw new Error('Invalid code file.');
    const before = v.nullable(file.before, v.sha);
    const after = v.nullable(file.after, v.digest);
    const bytes = v.integer(file.bytes);
    if ((!before && !after) || bytes > 8 * 1024 * 1024 || (!after && bytes))
      throw new Error('Invalid code file digests.');
    return { path: codePath(file.path), before, after, bytes };
  });
  v.unique(files.map((file) => file.path));
  if (
    files.length > 40 ||
    files.reduce((total, file) => total + file.bytes, 0) > 32 * 1024 * 1024 ||
    (result.action === 'ready' ? files.length === 0 : files.length !== 0)
  )
    throw new Error('Invalid code edit size.');
  return { ...result, files };
}
