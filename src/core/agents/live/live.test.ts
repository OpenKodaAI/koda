import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentLiveItem } from '@koda/contracts/entities/status';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { Principal } from '@koda/contracts/principal';
import { createDomainBus, isKodaError } from '../../kernel';
import { AGENT_COALESCE_MS, MAX_LIVE_STREAMS, createAgentLive, type AgentLive } from './live';
import { AGENT, AGENT_2, fact, fakeContext, fakeFacts, seedBase } from './testing';

/** `agents.live` (L10 §3.3, §5.6): the stream, its coalescing and its idle behaviour. */

let t: MigratedTestDb;
let facts: ReturnType<typeof fakeFacts>;
let live: AgentLive;
let unread = true;
let paused = new Set<string>();
let ctrl: AbortController;
let got: AgentLiveItem[];
let pump: Promise<void>;
let factsCalls = 0;

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const touch = (agentId: string) =>
  t.db.write((tx) => t.feed.append(tx, [{ topic: 'agents', entityId: agentId, op: 'upsert' }]));
const of = (agentId: string) => got.filter((item) => item.agentId === agentId);
const iso = (ms: number) => new Date(ms).toISOString();

function start(): void {
  ctrl = new AbortController();
  got = [];
  pump = (async () => {
    for await (const item of live.watch(ctrl.signal)) got.push(item);
  })();
}

beforeEach(async () => {
  t = migratedTestDb();
  seedBase(t.db, 2);
  facts = fakeFacts();
  unread = true;
  paused = new Set();
  factsCalls = 0;
  live = createAgentLive({
    clock: t.clock,
    feed: t.feed,
    bus: t.bus,
    domainBus: createDomainBus(),
    logger: t.logger,
    facts: {
      forAgent: (id) => {
        factsCalls += 1;
        return facts.forAgent(id);
      },
    },
    agents: { list: () => [AGENT, AGENT_2].map((id) => ({ id, paused: paused.has(id) })) },
    titles: { title: () => 'Plan' },
    notices: { unread: () => unread },
    context: fakeContext(),
  });
});

afterEach(async () => {
  ctrl?.abort();
  await pump?.catch(() => undefined);
  live.stop();
  t.close();
});

describe('agents.live', () => {
  it('sends one item per agent first, then changes only', async () => {
    start();
    await flush();
    expect(got.map((i) => [i.agentId, i.mood])).toEqual([
      [AGENT, 'idle'],
      [AGENT_2, 'idle'],
    ]);
    touch(AGENT);
    t.clock.advance(AGENT_COALESCE_MS);
    await flush();
    expect(got).toHaveLength(2);
  });

  it('L10 AC 11: a run moving through its phases moves the mood and the activity line', async () => {
    start();
    await flush();
    t.clock.advance(AGENT_COALESCE_MS);
    facts.set(AGENT, [fact({ runId: 'run_1', openStep: 'model' })]);
    touch(AGENT);
    await flush();
    expect(of(AGENT).at(-1)).toMatchObject({
      mood: 'thinking',
      workingCount: 1,
      activity: { key: 'agent.activity.thinking', params: { conversation: 'Plan' } },
    });
    t.clock.advance(AGENT_COALESCE_MS);
    facts.set(AGENT, [
      fact({
        runId: 'run_1',
        openStep: 'tool',
        activity: { key: 'agent.activity.tool', params: { tool: 'read_file' } },
      }),
    ]);
    touch(AGENT);
    await flush();
    expect(of(AGENT).at(-1)).toMatchObject({
      mood: 'working',
      activity: { key: 'agent.activity.tool', params: { tool: 'read_file' } },
    });
    t.clock.advance(AGENT_COALESCE_MS);
    facts.set(AGENT, [fact({ runId: 'run_1', state: 'waiting_approval' })]);
    touch(AGENT);
    await flush();
    expect(of(AGENT).at(-1)?.mood).toBe('waiting');
    expect(of(AGENT_2)).toHaveLength(1);
  });

  it('L10 §3.3: at most one item per agent per 250 ms, the latest value wins', async () => {
    start();
    await flush();
    facts.set(AGENT, [fact({ runId: 'run_1', openStep: 'model' })]);
    touch(AGENT);
    t.clock.advance(100);
    facts.set(AGENT, [fact({ runId: 'run_1', streamingText: true })]);
    touch(AGENT);
    await flush();
    expect(of(AGENT)).toHaveLength(1);
    t.clock.advance(150);
    await flush();
    expect(of(AGENT).map((i) => i.mood)).toEqual(['idle', 'speaking']);
    const seqs = got.map((i) => i.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it('L10 AC 11: success expires after 8 s on the clock, with no further event', async () => {
    facts.set(AGENT, [fact({ runId: 'run_1', state: 'completed', endedAt: iso(t.clock.now()) })]);
    start();
    await flush();
    expect(of(AGENT)[0]?.mood).toBe('success');
    t.clock.advance(7_999);
    await flush();
    expect(of(AGENT)).toHaveLength(1);
    t.clock.advance(1);
    await flush();
    expect(of(AGENT).map((i) => i.mood)).toEqual(['success', 'idle']);
  });

  it('L10 AC 11: error ends when its inbox item is read, or after 10 minutes', async () => {
    facts.set(AGENT, [fact({ runId: 'run_1', state: 'failed', endedAt: iso(t.clock.now()) })]);
    start();
    await flush();
    expect(of(AGENT)[0]?.mood).toBe('error');
    t.clock.advance(AGENT_COALESCE_MS);
    unread = false;
    t.db.write((tx) => t.feed.append(tx, [{ topic: 'inbox', entityId: 'inb_1', op: 'upsert' }]));
    await flush();
    expect(of(AGENT).map((i) => i.mood)).toEqual(['error', 'idle']);
  });

  it('L10 AC 11: a paused agent sleeps even with a run streaming', async () => {
    paused.add(AGENT);
    facts.set(AGENT, [fact({ runId: 'run_1', streamingText: true })]);
    start();
    await flush();
    expect(of(AGENT)[0]).toMatchObject({ mood: 'sleeping', workingCount: 1, activity: null });
  });

  it('idle Core: no stream means no handler, no timer and no read of the facts', async () => {
    facts.set(AGENT, [fact({ runId: 'run_1', state: 'completed', endedAt: iso(t.clock.now()) })]);
    start();
    await flush();
    expect(live.streams()).toBe(1);
    expect(t.clock.pendingTimers()).toBeGreaterThan(0);
    ctrl.abort();
    await pump;
    expect(live.streams()).toBe(0);
    expect(t.clock.pendingTimers()).toBe(0);
    const before = factsCalls;
    touch(AGENT);
    t.clock.advance(60_000);
    expect(factsCalls).toBe(before);
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('snapshot reads the facts without attaching anything', () => {
    facts.set(AGENT, [fact({ runId: 'run_1', openStep: 'model' })]);
    const items = live.snapshot();
    expect(items.find((i) => i.agentId === AGENT)?.mood).toBe('thinking');
    expect(live.streams()).toBe(0);
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('every item is a valid contract item', async () => {
    const spy = vi.fn();
    start();
    await flush();
    for (const item of got) spy(Object.keys(item).sort());
    expect(spy).toHaveBeenCalledWith(
      ['activity', 'agentId', 'contextUsage', 'mood', 'seq', 'workingCount'].sort(),
    );
  });

  it('adv-m3 renderer #12: a paired device gets activity keys without params', async () => {
    facts.set(AGENT, [fact({ runId: 'run_1', openStep: 'model' })]);
    const device: Principal = 'device:dev_00000000000000000000000001';
    const items: AgentLiveItem[] = [];
    const remote = new AbortController();
    const done = (async () => {
      for await (const item of live.watch(remote.signal, device)) items.push(item);
    })();
    start();
    await flush();
    expect(items.find((i) => i.agentId === AGENT)?.activity).toEqual({
      key: 'agent.activity.thinking',
    });
    expect(of(AGENT)[0]?.activity).toMatchObject({ params: { conversation: 'Plan' } });
    remote.abort();
    await done;
  });

  it('adv-m3 renderer #12: streams are capped; devices never take the desktop`s reserved slots', async () => {
    const ctrls: AbortController[] = [];
    const pumps: Promise<unknown>[] = [];
    const open = (principal: Principal) => {
      const c = new AbortController();
      ctrls.push(c);
      const it = live.watch(c.signal, principal);
      const first = it.next();
      pumps.push(
        first.then(async () => {
          for (;;) if ((await it.next()).done) return;
        }),
      );
      return first;
    };
    const device = (n: number): Principal => `device:dev_${String(n).padStart(26, '0')}`;
    for (let i = 0; i < MAX_LIVE_STREAMS - 4; i++) await open(device(i));
    const refused = await open(device(50)).catch((e: unknown) => e);
    expect(isKodaError(refused) && refused.code).toBe('agents.too_many_subscribers');
    await expect(open('local-desktop')).resolves.toMatchObject({ done: false });
    for (const c of ctrls) c.abort();
    await Promise.allSettled(pumps);
  });
});
