import { once } from 'node:events';
import type * as NativeFs from 'node:fs';
import { mkdirSync, realpathSync, renameSync, writeFileSync, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { settleOnClock, tempDir } from '../../kernel/testing';
import { committed } from './testing-run';
import { openCoreWithRestore } from '../compose';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';

// Keep native delivery, but allow a real open handle to report a runtime error.
const denied = vi.hoisted(() => new Set<string>());
const handles = vi.hoisted(() => new Map<string, FSWatcher>());
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NativeFs>();
  return {
    ...fs,
    promises: {
      ...fs.promises,
      open(...args: Parameters<typeof fs.promises.open>) {
        if (denied.has(String(args[0])))
          return Promise.reject(Object.assign(new Error('root unavailable'), { code: 'EACCES' }));
        return fs.promises.open(...args);
      },
    },
    watch(...args: Parameters<typeof fs.watch>) {
      const handle = fs.watch(...args);
      const path = String(args[0]);
      handles.set(path, handle);
      handle.once('close', () => {
        if (handles.get(path) === handle) handles.delete(path);
      });
      return handle;
    },
  };
});

async function live() {
  const server = await startFakeProviderServer([...defaultRoutes]);
  onTestFinished(() => server.close());
  const home = tempDir();
  onTestFinished(home.cleanup);
  const t = openTestCore({ flavour: 'desktop' }, undefined, {
    ports: {
      osUser: fakeOsUser({ homeDir: home.path }),
      keyWrapper: testKeyWrapper(),
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      network: { testProviderBase: server.url },
    },
  });
  onTestFinished(() => t.close());
  const { config, ports } = t.core;
  await t.core.drain('quit', 15000);
  let watched = 0;
  const boot = async (safeMode = false) => {
    const core = await openCoreWithRestore({ ...config, safeMode }, ports);
    watched = handles.size;
    core.markReady();
    return core;
  };
  let core = await boot();
  onTestFinished(async () => {
    await core.drain('quit', 15000);
  });
  const client = createInProcessClient(core);
  const { passphrase, clock } = t;
  await client.vault.setup({ method: 'passphrase', passphrase });
  const model = await connectFakeOllama(client, server.url);
  const form = tableForm(model.providerId, { modelId: model.modelId });
  const { value: agent } = await client.agents.create({ form });
  const root = realpathSync.native(agent.storage.outputDir);
  const next = join(home.path, 'Koda', 'mount', 'moved');
  async function change() {
    mkdirSync(next, { recursive: true });
    await client.agents.update({
      id: agent.id,
      rev: agent.rev,
      patch: { storage: { outputDir: next } },
    });
    return realpathSync.native(next);
  }
  async function restart(safeMode = false, offline?: () => Promise<void>) {
    await core.drain('quit', 15000);
    await offline?.();
    core = await boot(safeMode);
    const other = createInProcessClient(core);
    await other.vault.unlock({ passphrase });
    return other;
  }
  const state = (path: string) =>
    core.db.conn.prepare('select state from artifacts where path=?').pluck().get(path);
  function published(path: string, target: 'missing' | 'present', signal: AbortSignal) {
    return committed(core, signal, () => (state(path) === target ? target : undefined));
  }
  return {
    root,
    change,
    clock,
    state,
    client,
    agentId: agent.id,
    restart,
    watchedAtReady: () => watched,
    published,
    logger: ports.logger,
  };
}

it('L14 AC 11: creation and signed output changes switch live discovery without opening the gallery', async ({
  signal,
}) => {
  const t = await live();
  const observe = async (root: string) => {
    await expect.poll(() => handles.has(root)).toBe(true);
    const path = join(root, 'notice.md');
    const watcher = handles.get(root);
    if (!watcher) throw new Error('The output watcher closed before the write');
    const changed = once(watcher, 'change', { signal });
    writeFileSync(path, 'first');
    await changed;
    const publication = t.published(path, 'present', signal);
    expect(await settleOnClock(t.clock, publication, { stepMs: 500, horizonMs: 500 })).toBe(
      'present',
    );
  };
  await observe(t.root);
  const next = await t.change();
  await observe(next);
  await expect.poll(() => handles.has(t.root)).toBe(false);
  expect(t.state(join(t.root, 'notice.md'))).toBe('present');
});

it('L14 §6: an absent signed mount at restart hides only its own rows and retries automatically', async ({
  signal,
}) => {
  const t = await live();
  const track = async (root: string, text: string) => {
    const path = join(root, text + '.md');
    writeFileSync(path, text);
    return (await t.client.artifacts.track({ agentId: t.agentId, path })).value;
  };
  const former = await track(t.root, 'former');
  const next = await t.change();
  const current = await track(next, 'current');
  const drive = join(next, '..');
  await expect.poll(() => handles.has(next)).toBe(true);
  const closed = once(handles.get(next)!, 'close');
  const client = await t.restart(false, async () => {
    // Windows can deny a parent rename while the directory watcher is open.
    await closed;
    expect(handles.has(next)).toBe(false);
    renameSync(drive, drive + '-away');
  });
  await t.published(current.path, 'missing', signal);
  const page = await client.artifacts.list({ agentId: t.agentId, limit: 10 });
  expect(page.liveUpdates).toBe(false);
  expect(page.items.map((a) => a.id)).toEqual([former.id]);
  renameSync(drive + '-away', drive);
  t.clock.advance(600000);
  await t.published(current.path, 'present', signal);
  expect(handles.has(next)).toBe(true);
  expect((await client.artifacts.get({ id: current.id })).versions).toHaveLength(1);
});

it('L14 §5.7: unlocking and listing in safe mode start no live watches', async () => {
  const t = await live();
  await expect.poll(() => handles.has(t.root)).toBe(true);
  const client = await t.restart(true);
  const page = await client.artifacts.list({ agentId: t.agentId, limit: 10 });
  expect(page.liveUpdates).toBe(false);
  await expect.poll(() => handles.has(t.root)).toBe(false);
});

it('R5500, L01 §5.2: the Core is ready before it looks into the folder of an agent, and it can close at once', async () => {
  const t = await live();
  await expect.poll(() => handles.has(t.root)).toBe(true);
  await t.restart();
  expect(t.watchedAtReady()).toBe(0);
  await expect.poll(() => handles.has(t.root)).toBe(true);
  await t.restart();
  await t.restart();
  expect(t.watchedAtReady()).toBe(0);
  await expect.poll(() => handles.has(t.root)).toBe(true);
});

it('L14 §6: a running watcher error reconciles within one minute before ten-minute fallback', async ({
  signal,
}) => {
  const t = await live();
  const client = await t.restart();
  await client.artifacts.list({ agentId: t.agentId, limit: 10 });
  await expect.poll(() => handles.has(t.root)).toBe(true);
  await client.artifacts.rescan({ agentId: t.agentId });
  handles.get(t.root)?.emit('error', new Error('overflow'));
  const path = join(t.root, 'lost.md');
  writeFileSync(path, 'lost');
  t.clock.advance(60000);
  await t.published(path, 'present', signal);
  expect(handles.has(t.root)).toBe(false);
  t.clock.advance(600000);
  await expect.poll(() => handles.has(t.root)).toBe(true);
});

it('L14 AC 24: a denied root inspection at retry preserves rows and recovers without a list', async ({
  signal,
}) => {
  const t = await live();
  await expect.poll(() => handles.has(t.root)).toBe(true);
  await t.client.artifacts.rescan({ agentId: t.agentId });
  handles.get(t.root)?.emit('error', new Error('overflow'));
  const existing = join(t.root, 'visible.md');
  writeFileSync(existing, 'Existing');
  t.clock.advance(60_000);
  await t.published(existing, 'present', signal);
  await expect.poll(() => handles.has(t.root)).toBe(false);

  // Simulate a transient permission failure without changing real system permissions.
  const warnings = vi.spyOn(t.logger, 'warn');
  denied.add(t.root);
  try {
    t.clock.advance(600_000);
    await expect
      .poll(() => warnings.mock.calls.some(([message]) => message === 'artifact rescan failed'))
      .toBe(true);
    expect(t.state(existing)).toBe('present');
    expect(handles.has(t.root)).toBe(false);
  } finally {
    denied.delete(t.root);
    warnings.mockRestore();
  }

  const changed = join(t.root, 'unwatched.md');
  writeFileSync(changed, 'New file');
  t.clock.advance(599_999);
  expect(t.state(changed)).toBeUndefined();
  t.clock.advance(1);
  await expect.poll(() => handles.has(t.root)).toBe(true);
  await t.published(changed, 'present', signal);
  expect(t.state(existing)).toBe('present');
});
