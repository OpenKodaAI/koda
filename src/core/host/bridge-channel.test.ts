import { afterEach, describe, expect, it } from 'vitest';
import {
  BRIDGE_TIMEOUT_MS,
  MISSED_PONGS_LIMIT,
  PING_INTERVAL_MS,
  type CoreToMainMessage,
} from '@koda/contracts/host-bridge';
import { bridgeKeyWrapper, type Core } from '../api';
import { openTestCore } from '../api/testing';
import { EXIT_CODES, KodaError, type FakeClock } from '../kernel';
import {
  ACTIVITY_DEBOUNCE_MS,
  createHostChannel,
  EXIT_FLUSH_MS,
  PARENT_GONE_DEADLINE_MS,
  type PortServer,
} from './bridge-channel';

type Opened = ReturnType<typeof openTestCore>;

function harness() {
  const opened: Opened = openTestCore();
  const clock = opened.clock as FakeClock;
  const sent: CoreToMainMessage[] = [];
  const exits: number[] = [];
  const attached: string[] = [];
  const detached: string[] = [];
  const channel = createHostChannel({
    clock,
    post: (message) => sent.push(message),
    exit: (code) => exits.push(code),
    eventLoop: { lagMs: () => 4 },
  });
  const server: PortServer = {
    attach: (_port, context) => attached.push(`${context.principal}:${context.clientId}`),
    detach: (clientId) => detached.push(clientId),
  };
  return { opened, core: opened.core, clock, sent, exits, attached, detached, channel, server };
}

let current: Opened | undefined;
afterEach(() => {
  try {
    current?.close();
  } catch {
    // Already closed by the test.
  }
  current = undefined;
});

function setup() {
  const h = harness();
  current = h.opened;
  return h;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
/** The daily backup may run in a reader thread, and a drain waits in real time until it is gone. */
const drained = (core: Core) =>
  expect.poll(() => core.lifecycle.state, { timeout: 10_000 }).toBe('closing');
const fakePort = {} as never;

describe('host channel', () => {
  it('sends ready, then the first activity, and starts the stability timer', () => {
    const { core, channel, server, sent } = setup();
    channel.ready(core, server, 12);
    expect(sent.map((m) => m.type)).toEqual(['ready', 'activity']);
    expect(sent[0]).toMatchObject({ coreEpoch: 1, bootMs: 12, safeMode: false });
    expect(core.lifecycle.state).toBe('ready');
  });

  it('L01 §5.5: pushes activity to the quit gate when a change moves the run counts (250 ms)', () => {
    const { core, channel, server, sent, clock } = setup();
    let running = 0;
    const counted: Core = {
      ...core,
      activity: () => ({ ...core.activity(), runningRuns: running }),
    };
    channel.ready(counted, server, 1);
    const activities = () => sent.filter((m) => m.type === 'activity');
    expect(activities()).toHaveLength(1);
    running = 1;
    core.bus.emit('feed.appended', { head: 1 });
    core.bus.emit('feed.appended', { head: 2 });
    expect(activities()).toHaveLength(1);
    clock.advance(ACTIVITY_DEBOUNCE_MS);
    expect(activities().at(-1)).toMatchObject({ activity: { runningRuns: 1 } });
    expect(activities()).toHaveLength(2);
    // A change that leaves the counts as they were sends nothing.
    core.bus.emit('feed.appended', { head: 3 });
    clock.advance(ACTIVITY_DEBOUNCE_MS);
    expect(activities()).toHaveLength(2);
  });

  it('answers ping with the lifecycle state and event-loop lag (pong)', () => {
    const { core, channel, server, sent } = setup();
    channel.ready(core, server, 1);
    channel.handle({ type: 'call', id: 7, method: 'ping', params: {} }, []);
    expect(sent.at(-1)).toEqual({
      type: 'reply',
      id: 7,
      ok: true,
      result: { state: 'ready', eventLoopLagMs: 4 },
    });
  });

  it('L01 AC 7: quit samples both transitions before the 250 ms activity broadcast', () => {
    const { core, channel, server, sent } = setup();
    let running = 0;
    const activity = () => ({ ...core.activity(), runningRuns: running });
    channel.ready({ ...core, activity }, server, 1);
    for (const [id, count] of [
      [101, 1],
      [102, 0],
    ] as const) {
      running = count;
      core.bus.emit('feed.appended', { head: id });
      channel.handle({ type: 'call', id, method: 'activity.read', params: {} }, []);
      expect(sent.at(-1)).toEqual({ type: 'reply', id, ok: true, result: activity() });
    }
    expect(sent.filter((m) => m.type === 'activity')).toHaveLength(1);
  });

  it('L03 §5.8: answers media.fetchImage from the Core media module (a host off the list is blocked)', async () => {
    const { core, channel, server, sent } = setup();
    channel.ready(core, server, 1);
    channel.handle(
      {
        type: 'call',
        id: 9,
        method: 'media.fetchImage',
        params: { url: 'https://evil.example/a.png' },
      },
      [],
    );
    await flush();
    expect(sent.at(-1)).toEqual({
      type: 'reply',
      id: 9,
      ok: true,
      result: { status: 'blocked', host: 'evil.example' },
    });
    channel.handle(
      { type: 'call', id: 10, method: 'media.fetchImage', params: { url: 42 } as never },
      [],
    );
    await flush();
    // A malformed call is dropped at the boundary (the bridge schema), never answered.
    expect(sent.some((m) => m.type === 'reply' && m.id === 10)).toBe(false);
  });

  it('serves attached client ports and detaches them', () => {
    const { core, channel, server, attached, detached } = setup();
    channel.ready(core, server, 1);
    channel.handle(
      { type: 'attachClient', clientId: 'w1', windowId: 1, principal: 'local-desktop' },
      [fakePort],
    );
    channel.handle({ type: 'attachClient', clientId: 'sys', windowId: null, principal: 'system' }, [
      fakePort,
    ]);
    channel.handle({ type: 'detachClient', clientId: 'w1' }, []);
    expect(attached).toEqual(['local-desktop:w1', 'system:sys']);
    expect(detached).toEqual(['w1']);
  });

  it('ignores malformed messages, including a system client with a window', () => {
    const { core, channel, server, attached, sent } = setup();
    channel.ready(core, server, 1);
    const before = sent.length;
    channel.handle({ type: 'attachClient', clientId: 'x', windowId: 3, principal: 'system' }, [
      fakePort,
    ]);
    channel.handle({ type: 'nonsense' }, []);
    expect(attached).toEqual([]);
    expect(sent.length).toBe(before);
  });

  it('suspend and resume move the lifecycle and emit power events', () => {
    const { core, channel, server } = setup();
    channel.ready(core, server, 1);
    const seen: string[] = [];
    core.bus.on('power.suspended', () => seen.push('suspended'));
    core.bus.on('power.resumed', () => seen.push('resumed'));
    core.bus.on('network.changed', (e) => seen.push(`online:${String(e.online)}`));
    channel.handle({ type: 'suspend' }, []);
    expect(core.lifecycle.state).toBe('suspended');
    channel.handle({ type: 'resume' }, []);
    channel.handle({ type: 'network.changed', online: false }, []);
    // Accepted and ignored until the notifications package reads them (L25 §5.9, §5.10).
    channel.handle({ type: 'notify.clicked', id: 'inb_1' }, []);
    channel.handle(
      {
        type: 'presence',
        windowId: 'main',
        focused: true,
        visibleRoute: null,
        lastInputAt: '2026-12-29T09:00:00.000Z',
      },
      [],
    );
    expect(core.lifecycle.state).toBe('ready');
    expect(seen).toEqual(['suspended', 'resumed', 'online:false']);
  });

  it('L26 §5.14: a permission of the system that changed reaches the Core', () => {
    const { core, channel, server } = setup();
    const heard: string[] = [];
    const hostMessage: Core['hostMessage'] = ({ type }) => heard.push(type) > 0;
    channel.ready({ ...core, hostMessage }, server, 1);
    channel.handle({ type: 'os.permissionsChanged' }, []);
    expect(heard).toEqual(['os.permissionsChanged']);
  });

  it('prepareShutdown drains, marks a clean stop and exits 0', async () => {
    const { core, channel, server, exits, clock } = setup();
    channel.ready(core, server, 1);
    channel.handle({ type: 'prepareShutdown', reason: 'quit', deadlineMs: 15_000 }, []);
    await flush();
    clock.advance(EXIT_FLUSH_MS);
    await flush();
    expect(exits).toEqual([EXIT_CODES.clean]);
    expect(core.lifecycle.state).toBe('closing');
  });

  it('L01 AC 34: main gone (no message for 3 ping intervals) drains with a 5 s deadline and exits', async () => {
    const { core, channel, server, exits, clock } = setup();
    const drains: number[] = [];
    const drain = core.drain.bind(core);
    (core as { drain: Core['drain'] }).drain = (reason, deadlineMs) => {
      drains.push(deadlineMs);
      expect(reason).toBe('parent-closed');
      return drain(reason, deadlineMs);
    };
    channel.ready(core, server, 1);
    // Pings keep it alive.
    for (let i = 0; i < 5; i++) {
      clock.advance(PING_INTERVAL_MS);
      channel.handle({ type: 'call', id: i + 1, method: 'ping', params: {} }, []);
    }
    expect(exits).toEqual([]);
    clock.advance(PING_INTERVAL_MS * MISSED_PONGS_LIMIT);
    await flush();
    expect(drains).toEqual([PARENT_GONE_DEADLINE_MS]);
    await drained(core);
    await flush();
    clock.advance(EXIT_FLUSH_MS);
    await flush();
    expect(exits).toEqual([EXIT_CODES.clean]);
  });

  it('the main-gone watchdog sleeps while the Core is suspended and re-arms on resume', async () => {
    const { core, channel, server, exits, clock } = setup();
    channel.ready(core, server, 1);
    channel.handle({ type: 'suspend' }, []);
    // A long OS sleep: on wake no time-out fires before main's resume arrives.
    clock.advance(PING_INTERVAL_MS * MISSED_PONGS_LIMIT * 20);
    await flush();
    expect(exits).toEqual([]);
    expect(core.lifecycle.state).toBe('suspended');
    channel.handle({ type: 'resume' }, []);
    clock.advance(PING_INTERVAL_MS * MISSED_PONGS_LIMIT - 1);
    await flush();
    expect(exits).toEqual([]);
    clock.advance(1);
    await drained(core);
    await flush();
    clock.advance(EXIT_FLUSH_MS);
    await flush();
    expect(exits).toEqual([EXIT_CODES.clean]);
  });

  it('restartNormally (system.leaveSafeMode) drains, lets pending replies go out, then exits with the restart code', async () => {
    const { core, channel, server, exits, clock, sent } = setup();
    channel.ready(core, server, 1);
    channel.host.restartNormally();
    await flush();
    // The drain is done, but the process is still alive for what it queued.
    expect(core.lifecycle.state).toBe('closing');
    expect(exits).toEqual([]);
    channel.bootProgress({ phase: 'migrate', step: 0, of: 1 });
    expect(sent.at(-1)).toMatchObject({ type: 'boot.progress' });
    clock.advance(EXIT_FLUSH_MS - 1);
    await flush();
    expect(exits).toEqual([]);
    clock.advance(1);
    await flush();
    expect(exits).toEqual([EXIT_CODES.restartNormally]);
  });

  it('fatal sends the error and exits with its code', () => {
    const { channel, sent, exits } = setup();
    channel.fatal(new KodaError('core.datadir_locked', { params: { pid: 1, kind: 'desktop' } }), 3);
    expect(sent[0]).toMatchObject({ type: 'fatal', error: { code: 'core.datadir_locked' } });
    expect(exits).toEqual([3]);
  });

  it('bootProgress posts a validated boot.progress', () => {
    const { channel, sent } = setup();
    channel.bootProgress({ phase: 'migrate', step: 0, of: 3 });
    expect(sent).toEqual([{ type: 'boot.progress', phase: 'migrate', step: 0, of: 3 }]);
  });

  it('routes replies to the bridge client, and the key wrapper works end to end', async () => {
    const { core, channel, server, sent } = setup();
    channel.ready(core, server, 1);
    const wrapper = bridgeKeyWrapper(channel.bridge);
    const pending = wrapper.wrap('a2V5');
    const call = sent.at(-1);
    expect(call).toMatchObject({ type: 'call', method: 'vault.wrap', params: { key: 'a2V5' } });
    if (call?.type !== 'call') throw new Error('no call');
    channel.handle({ type: 'reply', id: call.id, ok: true, result: { wrapped: 'd3JhcA==' } }, []);
    await expect(pending).resolves.toBe('d3JhcA==');
  });

  it('L01 AC 31: a call main never answers fails core.host_timeout after 10 s', async () => {
    const { core, channel, server, clock } = setup();
    channel.ready(core, server, 1);
    const pending = channel.bridge.call('os.environment', {});
    clock.advance(BRIDGE_TIMEOUT_MS - 1);
    expect(channel.bridge.pending()).toBe(1);
    clock.advance(1);
    await expect(pending).rejects.toMatchObject({ code: 'core.host_timeout' });
  });
});
