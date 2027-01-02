import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { fullDisk } from '../../db/testing';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { KodaError } from '../../kernel';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';

it.each(['explicit', 'idle'])(
  'L15 AC 6 joins an %s stop until cleanup and refuses overlapping children',
  async (mode) => {
    const h = await harness();
    onTestFinished(h.cleanup);
    const id = await h.setup();
    h.enabled(id);
    const lease = await h.m.acquire(id, 'use');
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const close = vi.spyOn(lease.peer, 'close').mockImplementation(async () => gate);
    lease.release();
    const first = mode === 'explicit' ? h.m.stop({ id }, desktop) : h.clock.advance(60000);
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    const joined = vi.fn();
    const all = h.m.stopAll().then(joined);
    try {
      await setImmediate();
      const next = await h.m.acquire(id, 'use').catch((error: unknown) => error);
      expect.soft(joined).not.toHaveBeenCalled();
      expect.soft(h.peers.length).toBe(1);
      expect(next instanceof Error && 'code' in next && next.code).toBe('mcp.not_running');
    } finally {
      release();
      await Promise.all([first, all]);
    }
    expect(joined).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect((await h.m.start({ id }, desktop)).value.status).toBe('running');
    expect(h.peers).toHaveLength(2);
  },
);

it.skipIf(process.platform === 'win32')(
  'L15 AC 6 counts five OS spawn failures for an unchanged executable',
  async ({ onTestFinished }) => {
    const h = await harness();
    onTestFinished(h.cleanup);
    const command = join(h.home, 'launch');
    await writeFile(command, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const {
      value: { id, configHash },
    } = await h.m.createServer(
      { ...h.draft, launch: { kind: 'binary', command }, args: [] },
      desktop,
    );
    await h.m.consent({ id, configHash }, desktop);
    h.enabled(id);
    await chmod(command, 0o600);
    const spawn = vi.spyOn(h.mcpSpawner, 'spawn');
    const result = await Promise.resolve(h.m.start({ id }, desktop)).catch(
      (error: unknown) => error,
    );
    expect(result).toMatchObject({ code: 'mcp.spawn_failed' });
    for (let i = 1; i <= 4; i++) {
      h.clock.advance(1000 * 2 ** (i - 1) - 1);
      expect(spawn).toHaveBeenCalledTimes(i);
      h.clock.advance(1);
      await vi.waitFor(async () => {
        expect(spawn).toHaveBeenCalledTimes(i + 1);
        expect((await h.m.getServer({ id }, desktop)).status).toBe('error');
      });
    }
    h.clock.advance(600000);
    expect(spawn).toHaveBeenCalledTimes(5);
    expect(
      h.db.conn.prepare("SELECT count(*) FROM events WHERE name='mcp.server_failed'").pluck().get(),
    ).toBe(1);
  },
);

it('L15 AC 6 preserves a policy refusal without retrying the spawn', async ({ onTestFinished }) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const id = await h.setup();
  h.enabled(id);
  const spawn = vi
    .spyOn(h.mcpSpawner, 'spawn')
    .mockRejectedValue(new KodaError('guardrail.killed'));
  await expect(h.m.start({ id }, desktop)).rejects.toMatchObject({ code: 'guardrail.killed' });
  h.clock.advance(600000);
  expect(spawn).toHaveBeenCalledOnce();
  expect((await h.m.getServer({ id }, desktop)).status).toBe('error');
});

it('L15 §4.2 R5859: missed pings end a server that is idle, never one that works on a call', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const { value } = await h.m.createServer({ ...h.draft, idleStopMs: 0 }, desktop);
  const { id, configHash } = value;
  await h.m.consent({ id, configHash }, desktop);
  h.enabled(id);
  const lease = await h.m.acquire(id, 'use');
  const ping = vi.mocked(lease.peer.client.ping).mockRejectedValue(new Error('busy'));
  async function miss(times: number) {
    for (let i = 0; i < times; i++) {
      h.clock.advance(30_000);
      await setImmediate();
    }
  }
  await miss(12);
  expect(ping).toHaveBeenCalledTimes(12);
  expect(h.onInvalidate).not.toHaveBeenCalled();
  lease.release();
  await miss(3);
  await vi.waitFor(() => expect(h.onInvalidate).toHaveBeenCalledOnce());
});

it('L15 AC 6 joins a pending drain when retry expires in the same turn as transport loss', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const id = await h.setup();
  h.enabled(id);
  const lease = await h.m.acquire(id, 'use');
  const lost = lease.peer.client.onclose;
  lease.release();
  lost?.();
  h.clock.advance(1000);
  await vi.waitFor(() => expect(h.peers.length).toBe(2), { timeout: 5000 });
  lost?.();
  expect((await h.m.getServer({ id }, desktop)).status).toBe('running');
  expect(h.onInvalidate).toHaveBeenCalledOnce();
});

it('L15 §4.2 preserves an explicit stop during discovery even if the peer closes', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const id = await h.setup();
  h.enabled(id);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.onReady.mockImplementationOnce(() => gate);
  const start = h.m.acquire(id, 'use').catch((error: unknown) => error);
  try {
    await vi.waitFor(() => expect(h.onReady).toHaveBeenCalledOnce(), { timeout: 5000 });
    const connected = h.connect.mock.results[0];
    if (connected?.type !== 'return') throw new Error('Missing connection');
    const peer = await connected.value;
    const stop = h.m.stop({ id }, desktop);
    peer.client.onclose?.();
    release();
    await stop;
    expect(await start).toMatchObject({ code: 'rpc.cancelled' });
    h.clock.advance(60000);
    expect(h.connect).toHaveBeenCalledOnce();
    expect((await h.m.getServer({ id }, desktop)).status).toBe('stopped');
  } finally {
    release();
  }
});

describe('a server that cannot be put away (L15 §4.2, R5753)', () => {
  const unhandled = vi.fn();
  beforeEach(() => void process.on('unhandledRejection', unhandled.mockReset()));
  afterEach(() => void process.off('unhandledRejection', unhandled));
  const refused = () => {
    throw new Error('EBUSY: resource busy or locked');
  };

  it('L15 §4.2: an idle stop that fails ends nothing else, and the next call starts it again', async () => {
    const h = await harness();
    onTestFinished(h.cleanup);
    const id = await h.setup();
    h.enabled(id);
    const lease = await h.m.acquire(id, 'use');
    lease.release();
    const write = vi.spyOn(h.db, 'write').mockImplementation(refused);
    h.clock.advance(60_000);
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    await setImmediate();
    await setImmediate();
    write.mockRestore();
    expect((await h.m.start({ id }, desktop)).value.status).toBe('running');
    expect(unhandled).not.toHaveBeenCalled();
  });
});

it('R5768: a server that stops while the disk is full can start again', async () => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  onTestFinished(() => void process.off('unhandledRejection', unhandled));
  const id = await h.setup();
  h.enabled(id);
  (await h.m.acquire(id, 'use')).release();
  const room = fullDisk(h.db);
  h.clock.advance(60_000);
  await setImmediate();
  await vi.waitFor(async () =>
    expect((await h.m.getServer({ id }, desktop)).status).toBe('stopped'),
  );
  room();
  (await h.m.acquire(id, 'use')).release();
  expect(h.peers).toHaveLength(2);
  expect(unhandled).not.toHaveBeenCalled();
});

it('R5768: a server that is lost while the disk is full is tried again', async () => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  onTestFinished(() => void process.off('unhandledRejection', unhandled));
  const id = await h.setup();
  h.enabled(id);
  const lease = await h.m.acquire(id, 'use');
  const lost = lease.peer.client.onclose;
  lease.release();
  const room = fullDisk(h.db);
  lost?.();
  const status = async () => (await h.m.getServer({ id }, desktop)).status;
  // No process starts without its row.
  h.clock.advance(1_000);
  await vi.waitFor(async () => expect(await status()).toBe('error'));
  room();
  await vi.waitFor(async () => {
    h.clock.advance(1_000);
    expect(await status()).toBe('running');
  });
  expect(h.peers).toHaveLength(2);
  expect(unhandled).not.toHaveBeenCalled();
});
