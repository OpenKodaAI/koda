import { describe, expect, it } from 'vitest';
import { START_TIMEOUT_MS, STEP_TIMEOUT_MS } from '@koda/contracts/host-bridge';
import { KodaError } from '@koda/contracts/errors';
import { CORE_EXIT, Supervisor, UNREADY_STOP_MS, failedChoices } from './supervisor';
import {
  FakeMainClock,
  READY,
  fakeCores,
  recordingUi,
  type FakeChild,
} from './fake-core.test-support';

function setup(
  handleCall: (method: string, params: unknown) => Promise<unknown> = () =>
    Promise.reject(new KodaError('core.no_host')),
  over: { once?: true; onWentBack?: () => void } = {},
) {
  const clock = new FakeMainClock();
  const cores = fakeCores();
  const { ui, events } = recordingUi();
  const delivered: { id: number; port: string; epoch: number }[] = [];
  const systemPorts: (string | undefined)[] = [];
  const crashes: { code: number | null; state: string }[] = [];
  let ids = 0;
  const supervisor = new Supervisor<string>({
    clock,
    spawn: cores.spawn,
    channel: cores.channel,
    handleCall,
    ui,
    log: () => undefined,
    newClientId: () => `client-id-${++ids}`,
    onSystemPort: (port) => systemPorts.push(port),
    onCrash: (info) => crashes.push(info),
    ...over,
  });
  const window = (id: number) => ({
    id,
    isGone: () => false,
    deliver: (port: string, meta: { coreEpoch: number }) =>
      delivered.push({ id, port, epoch: meta.coreEpoch }),
  });
  return { clock, cores, events, supervisor, delivered, systemPorts, crashes, window };
}

/** Crashes the current Core and lets the backoff (at most 8 s for the first five) run out. */
function crashAndWait(t: ReturnType<typeof setup>): FakeChild {
  const child = t.cores.last();
  child.send(READY);
  child.exit(1);
  t.clock.advance(8_000);
  return t.cores.last();
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('supervisor (L01 §4.1)', () => {
  it('L03 AC 57: exposes only the client of the current window and Core generation', () => {
    const t = setup();
    t.supervisor.requestPort(t.window(3));
    expect(t.supervisor.clientForWindow(3)).toBeUndefined();
    t.supervisor.start();
    t.cores.last().send(READY);
    const first = t.supervisor.clientForWindow(3);
    expect(first).toBe('client-id-1');
    expect(t.supervisor.clientForWindow(4)).toBeUndefined();
    t.supervisor.requestPort(t.window(3));
    expect(t.supervisor.clientForWindow(3)).not.toEqual(first);
    t.cores.last().exit(1);
    expect(t.supervisor.clientForWindow(3)).toBeUndefined();
    t.clock.advance(8_000);
    t.cores.last().send(READY);
    expect(t.supervisor.clientForWindow(3)).toBe('client-id-3');
    t.supervisor.forget(3);
    expect(t.supervisor.clientForWindow(3)).toBeUndefined();
  });

  it('starts, runs on ready, and hands every window a port with the epoch', () => {
    const t = setup();
    t.supervisor.requestPort(t.window(1));
    t.supervisor.start();
    expect(t.supervisor.state).toBe('starting');
    expect(t.delivered).toEqual([]);
    t.cores.last().send(READY);
    expect(t.supervisor.state).toBe('running');
    expect(t.delivered).toEqual([{ id: 1, port: 'client-1', epoch: 1 }]);
    const attach = t.cores.last().posted.map((p) => p.message);
    expect(attach).toContainEqual({
      type: 'attachClient',
      clientId: 'client-id-1',
      windowId: 1,
      principal: 'local-desktop',
    });
    expect(attach).toContainEqual(
      expect.objectContaining({ type: 'attachClient', windowId: null, principal: 'system' }),
    );
    expect(t.systemPorts).toEqual(['client-2']);
  });

  it('backs off 500 ms, 1 s, 2 s … after crashes and restarts with the next epoch', () => {
    const t = setup();
    t.supervisor.start();
    t.cores.last().send(READY);
    t.cores.last().exit(null);
    expect(t.supervisor.state).toBe('backoff');
    t.clock.advance(499);
    expect(t.cores.children).toHaveLength(1);
    t.clock.advance(1);
    expect(t.cores.children).toHaveLength(2);
    expect(t.cores.last().epoch).toBe(2);
    t.cores.last().exit(1);
    t.clock.advance(999);
    expect(t.cores.children).toHaveLength(2);
    t.clock.advance(1);
    expect(t.cores.children).toHaveLength(3);
  });

  it('L01 AC 5: five crashes within 120 s start the Core in safe mode (safe-starting)', () => {
    const t = setup();
    t.supervisor.start();
    for (let i = 0; i < 4; i++) crashAndWait(t);
    expect(t.supervisor.state).toBe('starting');
    expect(t.cores.last().safeMode).toBe(false);
    const safe = crashAndWait(t);
    expect(t.supervisor.state).toBe('safe-starting');
    expect(safe.safeMode).toBe(true);
    safe.send({ ...READY, safeMode: true });
    expect(t.supervisor.state).toBe('safe-running');
  });

  it('safe mode: 3 crashes within 60 s go to failed; leaveSafeMode (exit 75) restarts normally', () => {
    const t = setup();
    t.supervisor.start();
    for (let i = 0; i < 5; i++) crashAndWait(t);
    let safe = t.cores.last();
    safe.send(READY);
    safe.exit(CORE_EXIT.restartNormally);
    expect(t.supervisor.state).toBe('starting');
    expect(t.cores.last().safeMode).toBe(false);

    for (let i = 0; i < 5; i++) crashAndWait(t);
    safe = t.cores.last();
    expect(safe.safeMode).toBe(true);
    safe.send(READY);
    safe.exit(1);
    expect(t.supervisor.state).toBe('safe-starting');
    t.cores.last().send(READY);
    t.cores.last().exit(1);
    expect(t.supervisor.state).toBe('safe-starting');
    t.cores.last().send(READY);
    t.cores.last().exit(1);
    expect(t.supervisor.state).toBe('failed');
    expect(t.events).toContain('failed:exit');
    t.supervisor.restart();
    expect(t.supervisor.state).toBe('starting');
    expect(t.cores.last().safeMode).toBe(false);
  });

  it('L01 AC 6: a Core that misses 3 pongs is killed and restarted (crash counted)', () => {
    const t = setup();
    t.supervisor.start();
    const child = t.cores.last();
    child.send(READY);
    // Answered pings keep it alive.
    for (let i = 0; i < 10; i++) {
      t.clock.advance(5_000);
      child.pong();
    }
    expect(child.killed).toBe(false);
    // Three ping intervals (15 s) with no pong: killed (L01 §4.1).
    t.clock.advance(14_999);
    expect(child.killed).toBe(false);
    t.clock.advance(1);
    expect(child.killed).toBe(true);
    child.exit(null);
    expect(t.supervisor.state).toBe('backoff');
    t.clock.advance(500);
    expect(t.cores.children).toHaveLength(2);
  });

  it('L01 AC 30: boot.progress every 10 s for 90 s keeps the Core; the updating window shows until ready', () => {
    const t = setup();
    t.supervisor.start();
    const child = t.cores.last();
    for (let s = 0; s < 90; s += 10) {
      child.send({ type: 'boot.progress', phase: 'migrate', step: s / 10, of: 9 });
      if (s === 0) expect(t.events).toEqual([]);
      t.clock.advance(10_000);
    }
    expect(child.killed).toBe(false);
    expect(t.events).toEqual(['updating:show']);
    child.send(READY);
    expect(t.events).toEqual(['updating:show', 'updating:hide']);
    expect(t.supervisor.state).toBe('running');
  });

  it('L01 AC 30: a Core silent for 30 s before ready is killed and counted, also in safe-starting', () => {
    const t = setup();
    t.supervisor.start();
    const child = t.cores.last();
    child.send({ type: 'boot.progress', phase: 'migrate', step: 0, of: 1 });
    // One step can take minutes on a large database, and the Core cannot say anything in it.
    t.clock.advance(STEP_TIMEOUT_MS - 1);
    expect(child.killed).toBe(false);
    child.send({ type: 'boot.progress', phase: 'migrate', step: 1, of: 1 });
    t.clock.advance(START_TIMEOUT_MS - 1);
    expect(child.killed).toBe(false);
    t.clock.advance(1);
    expect(child.killed).toBe(true);
    child.exit(null);
    expect(t.supervisor.state).toBe('backoff');
    expect(t.events).toEqual(['updating:show', 'updating:hide']);

    t.clock.advance(500);
    for (let i = 0; i < 4; i++) crashAndWait(t);
    const safe = t.cores.last();
    expect(t.supervisor.state).toBe('safe-starting');
    t.clock.advance(START_TIMEOUT_MS);
    expect(safe.killed).toBe(true);
  });

  it('R5668: a step that never ends is ended too', () => {
    const t = setup();
    t.supervisor.start();
    const child = t.cores.last();
    child.send({ type: 'boot.progress', phase: 'backup', step: 0, of: 1 });
    t.clock.advance(STEP_TIMEOUT_MS);
    expect(child.killed).toBe(true);
  });

  it('R5668: a first start and a small update show no window of their own', () => {
    const t = setup();
    t.supervisor.start();
    const child = t.cores.last();
    child.send({ type: 'boot.progress', phase: 'migrate', step: 0, of: 1 });
    t.clock.advance(300);
    child.send(READY);
    t.clock.advance(5_000);
    expect(t.events).toEqual([]);
  });

  it('L01 AC 31: a safe-running Core that misses 3 pongs is killed and counted', () => {
    const t = setup();
    t.supervisor.start();
    for (let i = 0; i < 5; i++) crashAndWait(t);
    const safe = t.cores.last();
    safe.send(READY);
    expect(t.supervisor.state).toBe('safe-running');
    t.clock.advance(14_999);
    expect(safe.killed).toBe(false);
    t.clock.advance(1);
    expect(safe.killed).toBe(true);
    safe.exit(null);
    expect(t.supervisor.state).toBe('safe-starting');
  });

  it('L01 AC 31: fatal core.invalid_config and db.sqlite_too_old go straight to failed, no retry', () => {
    for (const code of ['core.invalid_config', 'db.sqlite_too_old', 'db.newer_than_app']) {
      const t = setup();
      t.supervisor.start();
      t.cores.last().send({
        type: 'fatal',
        error: { code, retryable: false, message: { key: code } },
      });
      t.cores.last().exit(70);
      t.clock.advance(60_000);
      expect(t.supervisor.state).toBe('failed');
      expect(t.cores.children).toHaveLength(1);
      expect(t.events).toEqual([`failed:${code}`]);
    }
  });

  it('exit code 2 before ready is failed; core.datadir_locked is blocked, and Retry starts again', () => {
    const usage = setup();
    usage.supervisor.start();
    usage.cores.last().exit(CORE_EXIT.usage);
    expect(usage.supervisor.state).toBe('failed');

    const t = setup();
    t.supervisor.start();
    t.cores.last().send({
      type: 'fatal',
      error: {
        code: 'core.datadir_locked',
        retryable: false,
        message: { key: 'core.datadir_locked', params: { pid: 4242, kind: 'headless' } },
      },
    });
    t.cores.last().exit(3);
    expect(t.supervisor.state).toBe('blocked');
    expect(t.events).toEqual(['blocked:4242:headless']);
    t.supervisor.retry();
    expect(t.supervisor.state).toBe('starting');
    expect(t.cores.children).toHaveLength(2);
  });

  it('L01 AC 31: quit requested in backoff reaches stopped with no Core start', async () => {
    const t = setup();
    t.supervisor.start();
    t.cores.last().send(READY);
    t.cores.last().exit(1);
    expect(t.supervisor.state).toBe('backoff');
    await t.supervisor.stop();
    expect(t.supervisor.state).toBe('stopped');
    t.clock.advance(60_000);
    expect(t.cores.children).toHaveLength(1);
    t.supervisor.start();
    expect(t.cores.children).toHaveLength(1);
  });

  it('L01 AC 31: requestPort() during backoff is answered once ready arrives, never before', () => {
    const t = setup();
    t.supervisor.start();
    t.cores.last().send(READY);
    t.cores.last().exit(1);
    t.supervisor.requestPort(t.window(7));
    expect(t.delivered).toEqual([]);
    t.clock.advance(500);
    expect(t.supervisor.state).toBe('starting');
    expect(t.delivered).toEqual([]);
    t.cores.last().send(READY);
    // Port 1 went to the first Core's system client.
    expect(t.delivered).toEqual([{ id: 7, port: 'client-2', epoch: 2 }]);
  });

  it('stop drains a ready Core with prepareShutdown and kills it after the deadline', async () => {
    const t = setup();
    t.supervisor.start();
    const child = t.cores.last();
    child.send(READY);
    const stopped = t.supervisor.stop('quit', 15_000);
    expect(t.supervisor.state).toBe('stopping');
    expect(child.posted.at(-1)?.message).toEqual({
      type: 'prepareShutdown',
      reason: 'quit',
      deadlineMs: 15_000,
    });
    t.clock.advance(14_999);
    expect(child.killed).toBe(false);
    t.clock.advance(1);
    expect(child.killed).toBe(true);
    child.exit(null);
    await stopped;
    expect(t.supervisor.state).toBe('stopped');
  });

  it('stop gives a Core that is not ready 3 s', () => {
    const t = setup();
    t.supervisor.start();
    const child = t.cores.last();
    void t.supervisor.stop('os-shutdown', 5_000);
    t.clock.advance(UNREADY_STOP_MS);
    expect(child.killed).toBe(true);
  });

  it('answers Core → main calls with the result or main’s error', async () => {
    const t = setup((method) =>
      method === 'os.environment'
        ? Promise.resolve({ systemLanguages: ['en-US'], reducedMotion: false })
        : Promise.reject(new KodaError('net.blocked_scheme')),
    );
    t.supervisor.start();
    const child = t.cores.last();
    child.send(READY);
    child.send({ type: 'call', id: 1, method: 'os.environment', params: {} });
    child.send({
      type: 'call',
      id: 2,
      method: 'os.openExternal',
      params: { url: 'file:///tmp/x', source: 'link' },
    });
    await flush();
    const replies = child.posted.map((p) => p.message).filter((m) => m.type === 'reply');
    expect(replies).toContainEqual({
      type: 'reply',
      id: 1,
      ok: true,
      result: { systemLanguages: ['en-US'], reducedMotion: false },
    });
    expect(replies).toContainEqual(
      expect.objectContaining({
        id: 2,
        ok: false,
        error: expect.objectContaining({ code: 'net.blocked_scheme' }),
      }),
    );
    // A call main never answers fails core.host_timeout in the Core after 10 s (L01 AC 31):
    // core/host/bridge-channel.test.ts drives the real bridge client for that.
  });

  it('reports an unrequested exit as a crash (crash file), never a stop or a restart to normal mode', async () => {
    const t = setup();
    t.supervisor.start();
    t.cores.last().send(READY);
    t.cores.last().exit(null);
    expect(t.crashes).toEqual([{ code: null, state: 'running' }]);
    t.clock.advance(500);
    for (let i = 0; i < 4; i++) crashAndWait(t);
    const safe = t.cores.last();
    safe.send(READY);
    safe.exit(CORE_EXIT.restartNormally);
    expect(t.crashes).toHaveLength(5);
    const normal = t.cores.last();
    normal.send(READY);
    const stopped = t.supervisor.stop();
    normal.exit(0);
    await stopped;
    expect(t.crashes).toHaveLength(5);
  });

  it('L01 AC 35: a client without a window says so, and the Core of a removal is the only one', async () => {
    for (const code of [CORE_EXIT.restartNormally, 1]) {
      const t = setup(undefined, { once: true });
      t.supervisor.requestPort({ ...t.window(-2), windowless: true });
      t.supervisor.start();
      const child = t.cores.last();
      child.send(READY);
      expect(child.posted.map(({ message }) => message)).toContainEqual(
        expect.objectContaining({
          ...{ type: 'attachClient', windowId: null, principal: 'local-desktop' },
        }),
      );
      // The wipe asks for a new start, which would make the database again.
      child.exit(code);
      t.clock.advance(60_000);
      expect(t.cores.children).toHaveLength(1);
      expect(t.events).toEqual(['failed:exit']);
      await t.supervisor.stop();
    }
  });

  it('ignores malformed Core messages and messages from an old Core', () => {
    const t = setup();
    t.supervisor.start();
    const old = t.cores.last();
    old.send({ type: 'ready' });
    expect(t.supervisor.state).toBe('starting');
    old.send(READY);
    old.exit(1);
    t.clock.advance(500);
    old.send(READY);
    expect(t.supervisor.state).toBe('starting');
  });
});

describe('failed dialog (L01 §6)', () => {
  it('offers Restart, Open logs and Quit; no Restart for a fatal that cannot succeed on retry', () => {
    expect(failedChoices(undefined)).toEqual(['restart', 'restore', 'open-logs', 'quit']);
    expect(failedChoices('core.internal')).toEqual(['restart', 'restore', 'open-logs', 'quit']);
    for (const code of ['db.migration_failed', 'db.corrupt']) {
      expect(failedChoices(code)).toEqual(['restore', 'open-logs', 'quit']);
    }
    for (const code of ['db.newer_than_app', 'core.invalid_config', 'db.sqlite_too_old']) {
      expect(failedChoices(code)).toEqual(['open-logs', 'quit']);
    }
    // L29 §5.5: with a copy from before the last update.
    expect(failedChoices('db.migration_failed', true)[0]).toBe('go-back');
    expect(failedChoices('db.newer_than_app', true)).toEqual(['go-back', 'open-logs', 'quit']);
    expect(failedChoices('core.internal', true)[0]).toBe('restart');
    expect(failedChoices('core.invalid_config', true)).not.toContain('go-back');
  });

  it('L29 AC 14: exit 76 is no crash: main hears it, and the Core waits', () => {
    let heard = 0;
    const t = setup(undefined, { onWentBack: () => (heard += 1) });
    t.supervisor.start();
    t.cores.last().exit(CORE_EXIT.wentBack);
    t.clock.advance(60_000);
    expect({ heard, cores: t.cores.children.length }).toEqual({ heard: 1, cores: 1 });
    expect(t.crashes).toEqual([]);
    expect(t.events).toEqual([]);
    void t.supervisor.relaunch();
    return flush().then(() => expect(t.cores.children).toHaveLength(2));
  });

  it('L29 AC 14: "go back" ends the Core and starts it once, and a quit wins', async () => {
    const t = setup();
    t.supervisor.start();
    const first = t.cores.last();
    first.send(READY);
    const again = t.supervisor.relaunch();
    void t.supervisor.relaunch();
    expect(first.posted.at(-1)?.message).toMatchObject({
      type: 'prepareShutdown',
      reason: 'restart',
    });
    first.exit(0);
    await again;
    expect(t.cores.children).toHaveLength(2);
    expect(t.supervisor.state).toBe('starting');
    t.cores.last().send(READY);
    void t.supervisor.relaunch();
    const quit = t.supervisor.stop('quit');
    t.cores.last().exit(0);
    await quit;
    await flush();
    expect(t.cores.children).toHaveLength(2);
  });

  it('L03 §5.8: callCore answers by id; pings stay pongs; a Core exit rejects what is pending', async () => {
    const t = setup();
    t.supervisor.start();
    const child = t.cores.last();
    child.send(READY);
    await expect(setup().supervisor.callCore('media.fetchImage', {}, 1_000)).rejects.toThrow(
      'core.unavailable',
    );
    const asked = t.supervisor.callCore('media.fetchImage', { url: 'https://x/a.png' }, 10_000);
    const call = child.posted.map((p) => p.message).find((m) => m.type === 'call');
    if (call?.type !== 'call') throw new Error('no call posted');
    expect(call).toMatchObject({ method: 'media.fetchImage', params: { url: 'https://x/a.png' } });
    child.send({ type: 'reply', id: call.id, ok: true, result: { status: 'blocked', host: 'x' } });
    await expect(asked).resolves.toEqual({ status: 'blocked', host: 'x' });
    const failing = t.supervisor.callCore('media.fetchImage', { url: 'https://x/b.png' }, 10_000);
    const timedOut = t.supervisor.callCore('media.fetchImage', { url: 'https://x/c.png' }, 50);
    t.clock.advance(50);
    await expect(timedOut).rejects.toThrow('core.host_timeout');
    child.exit(1);
    await expect(failing).rejects.toThrow('core.unavailable');
  });
});
