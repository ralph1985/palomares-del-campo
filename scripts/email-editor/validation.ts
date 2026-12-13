function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error('Expected an object.');
  }
  return value;
}

export function string(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected a string.');
  return value;
}

export function nonempty(value: unknown): string {
  const result = string(value);
  if (!result.trim()) throw new Error('Expected a nonempty string.');
  return result;
}

export function integer(value: unknown, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error('Expected a safe integer in range.');
  }
  return value;
}

export function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Expected a boolean.');
  return value;
}

export function list<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error('Expected an array.');
  const items: unknown[] = value;
  return items.map(parse);
}

export function choice<const T extends readonly string[]>(value: unknown, options: T): T[number] {
  const found = options.find((option) => option === value);
  if (found === undefined) throw new Error('Unknown enum value.');
  return found;
}

export function nullable<T>(value: unknown, parse: (item: unknown) => T): T | null {
  return value === null ? null : parse(value);
}

export function matching(value: unknown, pattern: RegExp): string {
  const result = string(value);
  if (!pattern.test(result)) throw new Error('Invalid string format.');
  return result;
}

export const sha = (value: unknown): string => matching(value, /^[a-f0-9]{40}$/);
export const digest = (value: unknown): string => matching(value, /^[a-f0-9]{64}$/);
export const identifier = (value: unknown): string => matching(value, /^[a-zA-Z0-9-]{1,80}$/);
export const messageId = (value: unknown): string => matching(value, /^<[^<>\s@]+@[^<>\s@]+>$/);
export const address = (value: unknown): string =>
  matching(value, /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/);

export function httpsUrl(value: unknown): string {
  const result = string(value);
  const url = new URL(result);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Expected a public HTTPS URL without credentials.');
  }
  return result;
}

export function unique(values: readonly string[]): void {
  if (new Set(values).size !== values.length) throw new Error('Duplicate identity in state.');
}
