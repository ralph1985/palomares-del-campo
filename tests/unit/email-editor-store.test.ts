import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorStore, StoreBusyError } from '../../scripts/email-editor/store.ts';
import { receiveMessage } from '../../scripts/email-editor/inbox.ts';
import { beginDelivery, recoverInterruptedDeliveries } from '../../scripts/email-editor/outbox.ts';
import { simulatedMessage, simulationPolicy } from '../../scripts/email-editor/simulation.ts';
import { emptyState } from '../../scripts/email-editor/types.ts';
import { testContext } from '../fixtures/email-editor.ts';

const execFileAsync = promisify(execFile);
let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'email-editor-tests-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(temporary, { recursive: true, force: true });
});

const directory = (): string => path.join(temporary, 'state');

describe('editor private storage and recovery', () => {
  it('creates private state and atomically persists the receipt, request and outbox across restarts', async () => {
    let store = await EditorStore.open(directory());
    expect(await store.read()).toEqual(emptyState());
    const context = testContext();
    const state = await store.transact((current) =>
      receiveMessage(current, simulatedMessage(1), simulationPolicy, context),
    );
    expect((await fs.stat(directory())).mode & 0o777).toBe(0o700);
    const stateFile = path.join(directory(), 'state.json');
    expect((await fs.stat(stateFile)).mode & 0o777).toBe(0o600);
    const before = await fs.readFile(stateFile, 'utf8');
    store = await EditorStore.open(directory());
    expect(await store.read()).toEqual(state);
    await store.transact((current) =>
      receiveMessage(current, simulatedMessage(1), simulationPolicy, context),
    );
    expect(await fs.readFile(stateFile, 'utf8')).toBe(before);
    expect(await fs.readdir(directory())).toEqual(['state.json']);
  });

  it('leaves interrupted sends uncertain after restart instead of resending', async () => {
    const store = await EditorStore.open(directory());
    await store.transact((state) => {
      const received = receiveMessage(state, simulatedMessage(1), simulationPolicy, testContext());
      const id = received.outbox[0]?.id;
      if (!id) throw new Error('Missing outgoing message.');
      return beginDelivery(received, id);
    });
    const restarted = await EditorStore.open(directory());
    const state = await restarted.transact(recoverInterruptedDeliveries);
    expect(state.outbox[0]?.status).toBe('uncertain');
    expect(await restarted.read()).toEqual(state);
  });

  it('excludes concurrent writers and fails closed on a preexisting lock', async () => {
    const first = await EditorStore.open(directory());
    const second = await EditorStore.open(directory());
    const changes = () =>
      first.transact((state) =>
        receiveMessage(state, simulatedMessage(1), simulationPolicy, testContext()),
      );
    const results = await Promise.allSettled([changes(), second.transact((state) => state)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejection = results.find((result) => result.status === 'rejected');
    if (rejection?.status !== 'rejected') throw new Error('Expected contention.');
    expect(rejection.reason).toBeInstanceOf(StoreBusyError);
    await fs.writeFile(path.join(directory(), 'writer.lock'), '12345\n', { mode: 0o600 });
    await expect(changes()).rejects.toBeInstanceOf(StoreBusyError);
  });

  it('keeps the previous durable snapshot if a transition or atomic rename fails', async () => {
    const store = await EditorStore.open(directory());
    const context = testContext();
    const state = await store.transact((current) =>
      receiveMessage(current, simulatedMessage(1), simulationPolicy, context),
    );
    await expect(
      store.transact(() => {
        throw new Error('Rejected transition');
      }),
    ).rejects.toThrow('Rejected');
    expect(await store.read()).toEqual(state);
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('Interrupted rename'));
    await expect(
      store.transact((current) =>
        receiveMessage(current, simulatedMessage(2), simulationPolicy, context),
      ),
    ).rejects.toThrow('Interrupted');
    rename.mockRestore();
    expect(await store.read()).toEqual(state);
    expect(await fs.readdir(directory())).toEqual(['state.json']);
    await expect(store.transact((current) => ({ ...current, revision: 0 }))).rejects.toThrow(
      'revision',
    );
  });

  it('rejects malformed or unknown snapshots instead of silently starting over', async () => {
    const store = await EditorStore.open(directory());
    const stateFile = path.join(directory(), 'state.json');
    for (const body of ['{broken', '{"schemaVersion":2}', '{"schemaVersion":1}']) {
      await fs.writeFile(stateFile, body, { mode: 0o600 });
      await expect(store.transact((state) => state)).rejects.toThrow();
      expect(await fs.readFile(stateFile, 'utf8')).toBe(body);
      expect(await fs.readdir(directory())).not.toContain('writer.lock');
    }
  });

  it('rejects shared directories and symlinked directories or ancestors', async () => {
    await fs.mkdir(directory(), { mode: 0o755 });
    await fs.chmod(directory(), 0o755);
    await expect(EditorStore.open(directory())).rejects.toThrow('private');
    const linked = path.join(temporary, 'linked');
    await fs.symlink(directory(), linked);
    await expect(EditorStore.open(linked)).rejects.toThrow('private');
    await expect(EditorStore.open(path.join(linked, 'nested'))).rejects.toThrow('ancestors');
    await expect(EditorStore.open(path.join(temporary, 'missing', 'state'))).rejects.toThrow();
    await expect(
      EditorStore.open(path.join(process.cwd(), 'private-editor-state')),
    ).rejects.toThrow('outside');
  });

  it('rejects public, linked, nonregular and oversized state files', async () => {
    const store = await EditorStore.open(directory());
    const stateFile = path.join(directory(), 'state.json');
    const target = path.join(temporary, 'target');
    await fs.writeFile(target, JSON.stringify(emptyState()), { mode: 0o600 });
    await fs.symlink(target, stateFile);
    await expect(store.read()).rejects.toThrow();
    await fs.unlink(stateFile);
    await fs.link(target, stateFile);
    await expect(store.read()).rejects.toThrow('private');
    await fs.unlink(stateFile);
    await fs.writeFile(stateFile, JSON.stringify(emptyState()), { mode: 0o644 });
    await fs.chmod(stateFile, 0o644);
    await expect(store.read()).rejects.toThrow('private');
    await fs.chmod(stateFile, 0o600);
    await fs.truncate(stateFile, 32 * 1024 * 1024 + 1);
    await expect(store.read()).rejects.toThrow('size limit');
    await fs.unlink(stateFile);
    await fs.mkdir(stateFile, { mode: 0o700 });
    await expect(store.read()).rejects.toThrow('private');
  });
});

describe('local simulation command', () => {
  it('runs twice without emails, remote changes or duplicated requests', async () => {
    const command = [
      '--import',
      'tsx',
      'scripts/email-editor/simulate.ts',
      '--state-dir',
      directory(),
    ];
    const result = await execFileAsync(process.execPath, command);
    const store = await EditorStore.open(directory());
    const state = await store.read();
    expect(state.requests).toHaveLength(1);
    expect(state.receipts).toHaveLength(3);
    expect(state.outbox).toHaveLength(4);
    const before = await fs.readFile(path.join(directory(), 'state.json'), 'utf8');
    await execFileAsync(process.execPath, command);
    expect(await fs.readFile(path.join(directory(), 'state.json'), 'utf8')).toBe(before);
    expect(result.stdout).not.toContain('APROBAR');
  });

  it('fails with a redacted diagnostic on invalid arguments', async () => {
    await expect(
      execFileAsync(process.execPath, ['--import', 'tsx', 'scripts/email-editor/simulate.ts']),
    ).rejects.toMatchObject({ code: 1 });
  });
});
