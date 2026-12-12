import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EditorStore } from '../../scripts/email-editor/store.ts';
import { maximumMailBytes } from '../../scripts/email-editor/mail-types.ts';
import { rawMail } from '../fixtures/email-editor-mail.ts';

let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'mail-source-test-'));
});
afterEach(async () => {
  await fs.rm(temporary, { recursive: true, force: true });
});

describe('private original message retention', () => {
  it('retains the exact source once with private permissions and detects corruption', async () => {
    const store = await EditorStore.open(path.join(temporary, 'state'));
    const raw = rawMail();
    const digest = await store.saveSource(raw);
    expect(await store.saveSource(raw)).toBe(digest);
    const sources = path.join(temporary, 'state', 'sources');
    const sourcePath = path.join(sources, `${digest}.eml`);
    expect(await fs.readdir(sources)).toEqual([`${digest}.eml`]);
    expect(await fs.readFile(sourcePath)).toEqual(raw);
    expect((await fs.stat(sourcePath)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(sources)).mode & 0o777).toBe(0o700);
    await fs.writeFile(sourcePath, 'corrupted source');
    await expect(store.saveSource(raw)).rejects.toThrow('digest');
  });

  it('rejects oversized sources and unsafe storage directories', async () => {
    const root = path.join(temporary, 'state');
    const store = await EditorStore.open(root);
    await expect(store.saveSource(Buffer.alloc(maximumMailBytes + 1))).rejects.toThrow('size');
    const target = path.join(temporary, 'linked');
    await fs.mkdir(target, { mode: 0o700 });
    await fs.symlink(target, path.join(root, 'sources'));
    await expect(store.saveSource(rawMail())).rejects.toThrow('private');
  });

  it('excludes concurrent mail sessions while keeping snapshot transactions available', async () => {
    const store = await EditorStore.open(path.join(temporary, 'state'));
    let release: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const first = store.mailSession(async () => {
      started();
      await waiting;
    });
    await ready;
    try {
      await expect(store.mailSession(async () => undefined)).rejects.toThrow('locked');
      expect((await store.transact((state) => state)).revision).toBe(0);
    } finally {
      release();
      await first;
    }
    expect(await fs.readdir(path.join(temporary, 'state'))).not.toContain('mail-session.lock');
  });
});
