import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StatusSnapshotEntity, StatusWatchItem } from '@koda/contracts/entities/status';
import type { TodayUsage } from '@koda/contracts/entities/usage';
import type { Principal } from '@koda/contracts/principal';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { createDomainBus, isKodaError, type DomainBus } from '../kernel';
import type { RunningRun } from './ports';
import {
  HIDDEN_PATCH_MS,
  LOCAL_RESERVED,
  MAX_PER_PRINCIPAL,
  MAX_SUBSCRIBERS,
  STATUS_COALESCE_MS,
  createStatus,
  type Status,
} from './service';

/** The status stream (L22 §3.2, §5.1, §5.7; ACs 1–4, 13, 18, 19, 21–23). */

const AGENT = 'agt_00000000000000000000000001';
const AGENT_2 = 'agt_00000000000000000000000002';
const T0 = Date.UTC(2026, 0, 1, 12);

const emptyToday = (): TodayUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  tokens: 0,
  requests: 0,
  cliTurns: 0,
  billedMicro: 0,
  equivalentMicro: 0,
  unpricedRequests: 0,
  estimatedRequests: 0,
  topModels: [],
});

const run = (n: number, agentId = AGENT, over: Partial<RunningRun> = {}): RunningRun => ({
  agentId,
  runId: `run_${String(n).padStart(26, '0')}`,
  sessionId: 'ses_00000000000000000000000001',
  conversationId: 'cnv_00000000000000000000000001',
  startedAt: T0 + n * 1_000,
  activity: { key: 'agent.activity.thinking', params: { conversation: 'Plan' } },
  ...over,
});

let t: MigratedTestDb;
let domainBus: DomainBus;
let status: Status;
let running: RunningRun[];
let needsYou: number;
let unread: number;
let today: TodayUsage;
let killed: boolean;
let todayReads: number;
let sample: StatusSnapshotEntity['ports'];
let invalidate: (() => void) | undefined;
let focusChanges: string[];
const open: { ctrl: AbortController; pump: Promise<void> }[] = [];

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const touch = (topic: 'conversations' | 'guardrails' | 'inbox' = 'conversations') =>
  t.db.write((tx) => t.feed.append(tx, [{ topic, entityId: null, op: 'invalidate' }]));

interface Watcher {
  items: StatusWatchItem[];
  stop(): Promise<void>;
  /** The snapshot as the client holds it after applying every item. */
  state(): StatusSnapshotEntity;
}

function watch(
  options: {
    clientId?: string;
    principal?: Principal;
    visible?: boolean;
    focus?: Parameters<Status['setFocus']>[1];
  } = {},
): Watcher {
  const ctrl = new AbortController();
  const items: StatusWatchItem[] = [];
  const pump = (async () => {
    for await (const item of status.watch({
      clientId: options.clientId ?? `client-${open.length}`,
      principal: options.principal ?? 'local-desktop',
      visible: options.visible ?? true,
      focused: true,
      ...(options.focus ? { focus: options.focus } : {}),
      signal: ctrl.signal,
    })) {
      items.push(item);
    }
  })();
  open.push({ ctrl, pump });
  return {
    items,
    async stop() {
      ctrl.abort();
      await pump;
    },
    state() {
      let snapshot: StatusSnapshotEntity | undefined;
      for (const item of items) {
        if ('full' in item) snapshot = item.full;
        else if (snapshot) snapshot = Object.assign({}, snapshot, item.patch);
      }
      if (!snapshot) throw new Error('no full snapshot yet');
      return snapshot;
    },
  };
}

beforeEach(() => {
  t = migratedTestDb();
  t.clock.set(T0);
  domainBus = createDomainBus();
  running = [];
  needsYou = 0;
  unread = 0;
  today = emptyToday();
  killed = false;
  sample = null;
  todayReads = 0;
  focusChanges = [];
  status = createStatus({
    visibleProject(subject) {
      if (subject.number === 91) throw new Error('stale');
      const label = subject.repoId + '/' + (subject.number ?? subject.pipelineId ?? 'list');
      focusChanges.push('+' + label);
      return () => {
        focusChanges.push('-' + label);
      };
    },
    clock: t.clock,
    feed: t.feed,
    bus: t.bus,
    domainBus,
    logger: t.logger,
    terminals: {
      activeCount: () => (sample === null ? null : 1),
      ports: () => sample,
      onPortsChanged(fn) {
        invalidate = fn;
        return () => {
          invalidate = undefined;
        };
      },
    },
    version: '1.2.3',
    runs: { running: () => running },
    needsYou: { count: () => needsYou },
    inbox: { unread: () => unread },
    today: {
      today: () => {
        todayReads += 1;
        return today;
      },
    },
    killSwitch: { isEngaged: () => killed },
    sandbox: { local: () => ({ target: 'local', status: 'active' }) },
  });
});

afterEach(async () => {
  for (const { ctrl, pump } of open.splice(0)) {
    ctrl.abort();
    await pump.catch(() => undefined);
  }
  status.stop();
  t.close();
});

describe('status snapshot', () => {
  it('every M8 field is honest: unknown, none or absent, never invented', () => {
    const snapshot = status.snapshot();
    expect(snapshot).toMatchObject({
      ports: null,
      memoryBytes: null,
      cpuPercent: null,
      processes: null,
      sync: 'none',
      hostsOnline: null,
      hostsTotal: null,
      terminals: null,
      usage: [],
      autonomousHosts: [],
      sampledAt: null,
      version: '1.2.3',
      guardrails: { killSwitch: 'off', sandbox: { target: 'local', status: 'active' } },
    });
    expect(snapshot.ci).toBeUndefined();
    expect(snapshot.branch).toBeUndefined();
    expect(snapshot.remote).toBeUndefined();
  });

  it('L22 AC 2: two runs of one agent count as one running agent', () => {
    running = [run(1), run(2)];
    expect(status.snapshot().runningAgents).toBe(1);
    running = [run(1), run(2, AGENT_2)];
    expect(status.snapshot().runningAgents).toBe(2);
  });

  it('L22 AC 13: a device gets no process metrics, ports or activity params', () => {
    running = [run(1)];
    const device = status.view('device:dev_00000000000000000000000001');
    expect(device).toMatchObject({
      ports: null,
      processes: null,
      memoryBytes: null,
      cpuPercent: null,
    });
    expect(device.running[0]?.activity).toEqual({ key: 'agent.activity.thinking' });
    expect(status.view('local-desktop').running[0]?.activity.params).toEqual({
      conversation: 'Plan',
    });
  });
});

describe('status.watch', () => {
  it('L20 §5.12: polling follows a visible desktop window and closes at its last subscriber', async () => {
    const clientId = 'desk';
    const repoId = t.ids.next('rep');
    const first = { project: { repoId, number: 17 } };
    status.setFocus(clientId, first, 'local-desktop');
    const one = watch({ clientId, visible: false });
    await flush();
    expect(focusChanges).toEqual([]);
    status.setVisibility(clientId, 'local-desktop', { visible: true, focused: true });
    const two = watch({ clientId });
    const remote = watch({ clientId, principal: 'device:remote' });
    status.setFocus(clientId, { project: { repoId, number: 32 } }, 'device:remote');
    status.setVisibility(clientId, 'device:remote', { visible: false, focused: false });
    status.setFocus(clientId, first, 'local-desktop');
    await flush();
    expect(focusChanges).toEqual(['+' + repoId + '/17']);
    await one.stop();
    expect(focusChanges).toHaveLength(1);
    status.setFocus(clientId, { project: { repoId, pipelineId: 'run:42' } }, 'local-desktop');
    expect(focusChanges.slice(-2)).toEqual(['-' + repoId + '/17', '+' + repoId + '/run:42']);
    status.setVisibility(clientId, 'local-desktop', { visible: false, focused: false });
    expect(focusChanges.at(-1)).toBe('-' + repoId + '/run:42');
    status.setVisibility(clientId, 'local-desktop', { visible: true, focused: true });
    await two.stop();
    await remote.stop();
    expect(focusChanges.slice(-2)).toEqual(['+' + repoId + '/run:42', '-' + repoId + '/run:42']);
    expect(focusChanges).toHaveLength(6);
  });
  it('R4730: a stream that replaces the only one of a window takes its project again', async () => {
    const repoId = t.ids.next('rep');
    const focus = { project: { repoId, number: 17 } };
    const first = watch({ clientId: 'win', focus });
    await flush();
    await first.stop();
    const next = watch({ clientId: 'win', focus });
    await flush();
    const subject = repoId + '/17';
    expect(focusChanges).toEqual(['+' + subject, '-' + subject, '+' + subject]);
    await next.stop();
  });

  it('L20 §5.12: a stale project does not leak subscriptions and shutdown releases active interest once', async () => {
    const clientId = 'test-client';
    const repoId = t.ids.next('rep');
    status.setFocus(clientId, { project: { repoId, number: 91 } }, 'local-desktop');
    const stream = watch({ clientId });
    await flush();
    expect(status.subscribers()).toBe(1);
    status.setFocus(clientId, { project: { repoId } }, 'local-desktop');
    status.stop();
    await stream.stop();
    expect(focusChanges).toEqual(['+' + repoId + '/list', '-' + repoId + '/list']);
  });

  it('L22 AC 1: a run starting moves runningAgents within 250 ms; startedAt is the run`s', async () => {
    const w = watch();
    await flush();
    expect(w.items).toHaveLength(1);
    expect(w.state().runningAgents).toBe(0);
    t.clock.advance(STATUS_COALESCE_MS);
    running = [run(1)];
    touch();
    t.clock.advance(STATUS_COALESCE_MS);
    await flush();
    expect(w.state().runningAgents).toBe(1);
    expect(w.state().running[0]?.startedAt).toBe(new Date(T0 + 1_000).toISOString());
  });

  it('L20 AC 18: a PTY change reaches the status stream without a database write and stays private', async () => {
    const w = watch(),
      dev = watch({ principal: 'device:remote' });
    await flush();
    expect(w.state().ports).toBeNull();
    sample = [{ port: 5000, pid: 30, label: 'node', hostId: null }];
    invalidate?.();
    t.clock.advance(STATUS_COALESCE_MS);
    await flush();
    expect(w.state().terminals).toBe(1);
    expect(w.state().ports).toEqual(sample);
    expect(dev.state().ports).toBeNull();
    sample = [];
    invalidate?.();
    t.clock.advance(STATUS_COALESCE_MS);
    await flush();
    expect(w.state().ports).toEqual([]);
    await dev.stop();
    expect(invalidate).toBeDefined();
    await w.stop();
    expect(invalidate).toBeUndefined();
  });
  it('L22 AC 19: every subscription, a reconnect with `after` included, starts with a full snapshot', async () => {
    const first = watch({ clientId: 'a' });
    await flush();
    t.clock.advance(STATUS_COALESCE_MS);
    needsYou = 3;
    touch('guardrails');
    await flush();
    expect(first.items.map((i) => ('full' in i ? 'full' : 'patch'))).toEqual(['full', 'patch']);
    const second = watch({ clientId: 'a' });
    await flush();
    expect(second.items).toHaveLength(1);
    expect(second.items[0]).toMatchObject({ full: { needsYou: 3 } });
  });

  it('L22 AC 3 and 21: usage.recorded updates the today fields within 1 s, billed and equivalent apart', async () => {
    const w = watch();
    await flush();
    t.clock.advance(STATUS_COALESCE_MS);
    today = { ...emptyToday(), tokens: 1_500, billedMicro: 0, equivalentMicro: 12_345_000 };
    domainBus.emit('usage.recorded', {
      usageEventId: 'use_00000000000000000000000001',
      billedMicro: 0,
      equivalentMicro: 12_345_000,
    });
    await flush();
    expect(w.state()).toMatchObject({
      todayTokens: 1_500,
      todayCostUsd: 0,
      todayEquivalentUsd: 12.345,
    });
  });

  it('L22 §5.1: an unpriced day is null, not 0', () => {
    today = { ...emptyToday(), billedMicro: null, equivalentMicro: null, unpricedRequests: 2 };
    expect(status.snapshot()).toMatchObject({ todayCostUsd: null, todayEquivalentUsd: null });
  });

  it('L22 AC 4: with no events nothing changes and no timer runs, ten minutes later', async () => {
    const w = watch();
    await flush();
    expect(t.clock.pendingTimers()).toBe(0);
    t.clock.advance(10 * 60_000);
    await flush();
    expect(w.items).toHaveLength(1);
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('L22 AC 18: a burst of 1,000 events makes at most 4 patches a second', async () => {
    const w = watch();
    await flush();
    for (let step = 0; step < 100; step++) {
      for (let i = 0; i < 10; i++) {
        needsYou += 1;
        touch('inbox');
      }
      t.clock.advance(10);
      await flush();
    }
    t.clock.advance(STATUS_COALESCE_MS);
    await flush();
    const patches = w.items.length - 1;
    expect(patches).toBeGreaterThan(0);
    expect(patches).toBeLessThanOrEqual(5);
    expect(w.state().needsYou).toBe(1_000);
  });

  it('L22 AC 22: needsYou follows the count and reaches a hidden client within 250 ms', async () => {
    const visible = watch({ clientId: 'v' });
    const hidden = watch({ clientId: 'h', visible: false });
    await flush();
    status.setVisibility('h', 'local-desktop', { visible: false, focused: false });
    t.clock.advance(STATUS_COALESCE_MS);
    needsYou = 2;
    touch('inbox');
    t.clock.advance(STATUS_COALESCE_MS);
    await flush();
    expect(visible.state().needsYou).toBe(2);
    expect(hidden.state().needsYou).toBe(2);
  });

  it('L22 AC 23: engaging the kill switch reaches every subscriber, hidden ones too, within 250 ms', async () => {
    const visible = watch({ clientId: 'v' });
    const hidden = watch({ clientId: 'h', visible: false });
    await flush();
    status.setVisibility('h', 'local-desktop', { visible: false, focused: false });
    t.clock.advance(STATUS_COALESCE_MS);
    killed = true;
    touch('guardrails');
    t.clock.advance(STATUS_COALESCE_MS);
    await flush();
    expect(visible.state().guardrails.killSwitch).toBe('engaged');
    expect(hidden.state().guardrails.killSwitch).toBe('engaged');
  });

  it('L22 §5.7: a hidden client gets other changes at most every 5 s, and at once when it shows', async () => {
    const hidden = watch({ clientId: 'h', visible: false });
    await flush();
    status.setVisibility('h', 'local-desktop', { visible: false, focused: false });
    t.clock.advance(STATUS_COALESCE_MS);
    unread = 4;
    touch('inbox');
    t.clock.advance(STATUS_COALESCE_MS);
    await flush();
    expect(hidden.state().notificationsUnread).toBe(0);
    t.clock.advance(HIDDEN_PATCH_MS);
    await flush();
    expect(hidden.state().notificationsUnread).toBe(4);
    unread = 5;
    touch('inbox');
    t.clock.advance(STATUS_COALESCE_MS);
    await flush();
    expect(hidden.state().notificationsUnread).toBe(4);
    status.setVisibility('h', 'local-desktop', { visible: true, focused: true });
    t.clock.advance(STATUS_COALESCE_MS);
    await flush();
    expect(hidden.state().notificationsUnread).toBe(5);
  });

  it('L22 AC 13: a device subscriber receives the process fields as null', async () => {
    const device = watch({ clientId: 'd', principal: 'device:dev_00000000000000000000000001' });
    await flush();
    expect(device.state()).toMatchObject({
      ports: null,
      processes: null,
      memoryBytes: null,
      cpuPercent: null,
    });
  });

  const refused = async (clientId: string, principal: Principal) => {
    const extra = status.watch({
      clientId,
      principal,
      visible: true,
      focused: true,
      signal: new AbortController().signal,
    });
    const error = await extra.next().catch((e: unknown) => e);
    return isKodaError(error) && error.code === 'status.too_many_subscribers';
  };
  const device = (n: number): Principal => `device:dev_${String(n).padStart(26, '0')}`;

  it('adv-m3 renderer #12: at most 8 streams per principal, 16 in all', async () => {
    for (let i = 0; i < MAX_PER_PRINCIPAL; i++) watch({ clientId: `c${i}` });
    await flush();
    expect(await refused('extra', 'local-desktop')).toBe(true);
    for (let i = 0; i < MAX_PER_PRINCIPAL; i++)
      watch({ clientId: `d${i}`, principal: device(1 + (i % 2)) });
    await flush();
    expect(status.subscribers()).toBe(MAX_SUBSCRIBERS);
    expect(await refused('extra-2', device(3))).toBe(true);
  });

  it('adv-m3 renderer #12: paired devices can never take the desktop`s reserved slots', async () => {
    const remoteMax = MAX_SUBSCRIBERS - LOCAL_RESERVED;
    for (let i = 0; i < remoteMax; i++) watch({ clientId: `d${i}`, principal: device(i) });
    await flush();
    expect(status.subscribers()).toBe(remoteMax);
    expect(await refused('another-device', device(99))).toBe(true);
    // The desktop's reconnect still gets in.
    const desk = watch({ clientId: 'desktop' });
    await flush();
    expect(desk.items).toHaveLength(1);
  });

  it('adv-m3 renderer #10: "today" rolls over at local midnight on an idle Core while watched', async () => {
    let midnight = T0 + 12 * 3_600_000;
    const days: number[] = [];
    status = createStatus({
      clock: t.clock,
      feed: t.feed,
      bus: t.bus,
      domainBus,
      logger: t.logger,
      version: '1.2.3',
      runs: { running: () => running },
      needsYou: { count: () => needsYou },
      inbox: { unread: () => unread },
      today: { today: () => today, dayEndsAt: () => midnight },
      killSwitch: { isEngaged: () => killed },
      sandbox: { local: () => ({ target: 'local', status: 'active' }) },
      onDayChanged: () => days.push(t.clock.now()),
    });
    today = { ...emptyToday(), tokens: 5_000, requests: 3 };
    const w = watch();
    await flush();
    expect(w.state().todayTokens).toBe(5_000);
    // Midnight passes with no write at all: the new day starts at zero.
    today = emptyToday();
    t.clock.advance(12 * 3_600_000 - 1);
    await flush();
    expect(w.state().todayTokens).toBe(5_000);
    midnight += 24 * 3_600_000;
    t.clock.advance(1);
    await flush();
    expect(w.state().todayTokens).toBe(0);
    expect(days).toEqual([T0 + 12 * 3_600_000]);
    // A suspended machine may wake before the duration timer has fired.
    today = { ...emptyToday(), tokens: 23 };
    const wake = midnight + 1_000;
    midnight += 24 * 3_600_000;
    t.clock.set(wake);
    t.bus.emit('power.resumed', { at: new Date(wake).toISOString() });
    t.bus.emit('power.resumed', { at: new Date(wake).toISOString() });
    await flush();
    expect(w.state().todayTokens).toBe(23);
    expect(days).toEqual([T0 + 12 * 3_600_000, wake]);
    // Re-armed for the next midnight; gone with the last stream.
    expect(t.clock.pendingTimers()).toBeGreaterThan(0);
    await w.stop();
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('adv-m3 renderer #20: a client`s window state is dropped with its last stream', async () => {
    const hidden = watch({ clientId: 'h', visible: false });
    await flush();
    await hidden.stop();
    // Reopened visible: no stale hidden state holds its patches back.
    const again = watch({ clientId: 'h' });
    await flush();
    t.clock.advance(STATUS_COALESCE_MS);
    unread = 3;
    touch('inbox');
    t.clock.advance(STATUS_COALESCE_MS);
    await flush();
    expect(again.state().notificationsUnread).toBe(3);
  });

  it('L22 §8: usage.today is read at most once a second between usage events', async () => {
    watch();
    await flush();
    const first = todayReads;
    for (let i = 0; i < 3; i++) {
      t.clock.advance(STATUS_COALESCE_MS - 1);
      touch();
      await flush();
    }
    expect(todayReads - first).toBeLessThanOrEqual(1);
  });

  it('idle Core: the last stream ending leaves no handler, timer or read behind', async () => {
    const w = watch();
    await flush();
    await w.stop();
    expect(status.subscribers()).toBe(0);
    const reads = todayReads;
    touch();
    t.clock.advance(60_000);
    expect(todayReads).toBe(reads);
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('the in-process stream: full first, then patches, until unsubscribe', () => {
    const items: StatusWatchItem[] = [];
    const sub = status.subscribe((item) => items.push(item));
    expect(items).toHaveLength(1);
    t.clock.advance(STATUS_COALESCE_MS);
    needsYou = 1;
    touch('inbox');
    expect(items.map((i) => ('full' in i ? 'full' : 'patch'))).toEqual(['full', 'patch']);
    sub.unsubscribe();
    needsYou = 2;
    touch('inbox');
    expect(items).toHaveLength(2);
  });
});
