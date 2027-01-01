import { afterEach, describe, expect, it } from 'vitest';
import type { StatusWatchItem } from '@koda/contracts/entities/status';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import {
  createInProcessClient,
  fakeHostBridge,
  openTestCore,
  type FakeHostBridge,
} from '../testing';

/**
 * Package L over a composed Core (M3 breakdown §2.5 step 10): `agents.live`, `usage.today`,
 * `status.*`, A's budgets reading L's `Spend`, the tray's counts and `system.activity` — every
 * number from the database the Core opened, the run table driven by SQL as S's engine would.
 */

let t: ReturnType<typeof openTestCore> | undefined;
let bridge: FakeHostBridge;
afterEach(() => {
  t?.close();
  t = undefined;
});

async function open() {
  bridge = fakeHostBridge({ 'tray.setState': () => ({ ok: true }) });
  t = openTestCore({}, undefined, { ports: { hostBridge: bridge } });
  const client = createInProcessClient(t.core);
  const starters = await client.onboarding.starterTeam({});
  await client.onboarding.createTeam({
    starters: starters.slice(0, 2).map(({ id, name, role }) => ({ id, name, role })),
    idempotencyKey: '01JM0CK0000000000000SEED01',
  });
  return client;
}

function db() {
  if (!t) throw new Error('no core');
  return t.core.db;
}

/** A run row in `status`, with the feed row S's transition writes in the same transaction. */
function insertRun(agentId: string, status: string, n: number): string {
  const conn = db().conn;
  const conversation = conn
    .prepare('select id from conversations where lead_agent_id = ? limit 1')
    .pluck()
    .get(agentId) as string;
  let session = conn
    .prepare('select id from sessions where conversation_id = ? limit 1')
    .pluck()
    .get(conversation) as string | undefined;
  const runId = `run_${String(n).padStart(26, '0')}`;
  db().write((tx) => {
    if (!session) {
      session = `ses_${String(n).padStart(26, '0')}`;
      tx.conn
        .prepare(
          `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
           values (?, ?, 'new', 'empty', 0)`,
        )
        .run(session, conversation);
    }
    tx.conn
      .prepare(
        `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
           initiating_principal, queue_ord, runtime, model_id, provider_connection_id, effort,
           permission_mode, root_run_id, started_at, queued_at, updated_at)
         values (?, ?, ?, ?, ?, 'user', 'local-desktop', ?, 'native', 'prv_1:m', 'prv_1',
           'medium', 'ask', ?, ?, 0, 0)`,
      )
      .run(runId, session, conversation, agentId, status, n, runId, t?.clock.now() ?? 0);
    t?.core.feed.append(tx, [{ topic: 'agents', entityId: agentId, op: 'upsert' }]);
  });
  return runId;
}

describe('package L on a composed Core', () => {
  it('serves every L procedure and answers from real state', async () => {
    const client = await open();
    const hello = await client.system.hello({
      contractVersion: CONTRACT_VERSION,
      client: { kind: 'dev', version: '1' },
    });
    for (const path of [
      'agents.live',
      'usage.today',
      'status.snapshot',
      'status.watch',
      'status.setFocus',
      'status.setVisibility',
    ]) {
      expect(hello.capabilities).toContain(`${path}@0.4`);
    }
    const snapshot = await client.status.snapshot({});
    expect(snapshot).toMatchObject({
      runningAgents: 0,
      needsYou: 0,
      todayTokens: 0,
      ports: [],
      memoryBytes: null,
      sync: 'none',
      guardrails: { killSwitch: 'off', sandbox: { target: 'local' } },
      version: '9.9.9-test',
    });
  });

  it('L10 §3.1, R5686: a page of agents says what each agent says, with one statement per kind of row', async () => {
    const client = await open();
    const starters = await client.onboarding.starterTeam({});
    await client.onboarding.createTeam({
      starters: starters.slice(2).map(({ id, name, role }) => ({ id, name, role })),
      idempotencyKey: '01JM0CK0000000000000SEED02',
    });
    const { items } = await client.agents.list({});
    expect(items.length).toBeGreaterThan(3);
    const [first, second, third] = items;
    if (!first || !second || !third) throw new Error('no agents');
    insertRun(first.id, 'running', 1);
    insertRun(first.id, 'queued', 2);
    insertRun(second.id, 'completed', 3);
    insertRun(third.id, 'failed', 4);
    db().write((tx) => {
      tx.conn.prepare("update runs set ended_at = 5 where status in ('completed', 'failed')").run();
      tx.conn
        .prepare(
          `insert into agent_disabled_skills (agent_id, skill_id)
           select ?, id from skills where scope = 'global' limit 2`,
        )
        .run(first.id);
    });

    const shown = (await client.agents.list({})).items;
    expect(shown.map(({ workingCount }) => workingCount)[0]).toBe(1);
    for (const item of shown) {
      expect(await client.agents.get({ id: item.id })).toMatchObject(item);
    }

    const statementsOf = async (limit: number) => {
      let seen = 0;
      db().observe({
        elapsed: () => 0,
        statement: () => void (seen += 1),
        transaction: () => undefined,
      });
      try {
        await client.agents.list({ limit });
      } finally {
        db().observe(undefined);
      }
      return seen;
    };
    // The two that stay per agent are the signed row and what narrows it (L03 §5.14).
    const idle = shown.length - 1;
    const more = (await statementsOf(shown.length)) - (await statementsOf(idle));
    expect(more).toBeLessThanOrEqual(3);
  });

  it('L22 AC 1 and 2: running agents and runs come from the run table; two runs of an agent count once', async () => {
    const client = await open();
    const [agent] = (await client.agents.list({})).items;
    if (!agent) throw new Error('no agent');
    insertRun(agent.id, 'running', 1);
    insertRun(agent.id, 'running', 2);
    insertRun(agent.id, 'queued', 3);
    const snapshot = await client.status.snapshot({});
    expect(snapshot.runningAgents).toBe(1);
    expect(snapshot.running).toHaveLength(2);
    expect(snapshot.running[0]?.agentId).toBe(agent.id);
    expect(snapshot.running[0]?.activity.key).toBe('agent.activity.thinking');
  });

  it('L22 AC 1: status.watch sends a full snapshot, then a patch within 250 ms of the run', async () => {
    const client = await open();
    const [agent] = (await client.agents.list({})).items;
    if (!agent) throw new Error('no agent');
    const controller = new AbortController();
    const items: StatusWatchItem[] = [];
    const frames = await client.status.watch(
      { clientId: 'win-1', visible: true, focused: true },
      { signal: controller.signal },
    );
    const done = (async () => {
      for await (const item of frames) items.push(item);
    })().catch(() => undefined);
    await expect.poll(() => items.length).toBe(1);
    expect('full' in (items[0] ?? {})).toBe(true);
    t?.clock.advance(250);
    insertRun(agent.id, 'running', 1);
    t?.clock.advance(250);
    await expect.poll(() => items.length).toBe(2);
    expect(items[1]).toMatchObject({ patch: { runningAgents: 1 } });
    controller.abort();
    await done;
  });

  it('L10 §3.3: agents.live sends every agent first, then the mood of a run', async () => {
    const client = await open();
    const agents = (await client.agents.list({})).items;
    const controller = new AbortController();
    const items: { agentId: string; mood: string; workingCount: number }[] = [];
    const frames = await client.agents.live({}, { signal: controller.signal });
    const done = (async () => {
      for await (const item of frames) items.push(item);
    })().catch(() => undefined);
    await expect.poll(() => items.length).toBe(agents.length);
    expect(new Set(items.map((i) => i.mood))).toEqual(new Set(['idle']));
    t?.clock.advance(250);
    const target = agents[0];
    if (!target) throw new Error('no agent');
    insertRun(target.id, 'running', 1);
    await expect.poll(() => items.at(-1)?.mood).toBe('thinking');
    expect(items.at(-1)).toMatchObject({ agentId: target.id, workingCount: 1 });
    controller.abort();
    await done;
  });

  it('adv-m3 renderer #1: agents.get/list show the live working count and context share; null without a snapshot', async () => {
    const client = await open();
    const [agent] = (await client.agents.list({})).items;
    if (!agent) throw new Error('no agent');
    // No run, no snapshot: nothing is working and the share is unknown, never 0.
    expect(agent).toMatchObject({ workingCount: 0, contextUsage: null, mood: 'idle' });
    const runId = insertRun(agent.id, 'running', 1);
    const session = db()
      .conn.prepare('select session_id from runs where id = ?')
      .pluck()
      .get(runId) as string;
    db().write((tx) =>
      tx.conn
        .prepare(
          `insert into context_snapshots (session_id, model_id, limit_tokens, auto_compact,
             buffer_tokens, categories, deferred, dropped, used_tokens, source, as_of_seq, updated_at)
           values (?, 'prv_1:m', 200000, 'auto', 0, ?, '[]', '[]', 120000, 'estimate', 0, 0)`,
        )
        .run(
          session,
          JSON.stringify([
            { id: 'messages', tokens: 100_000 },
            { id: 'system', tokens: 20_000 },
          ]),
        ),
    );
    const got = await client.agents.get({ id: agent.id });
    expect(got).toMatchObject({ workingCount: 1, contextUsage: 0.6, mood: 'thinking' });
    const listed = (await client.agents.list({})).items.find((a) => a.id === agent.id);
    expect(listed).toMatchObject({ workingCount: 1, contextUsage: 0.6 });
  });

  it('L22 §5.4: an idle terminal registry is zero, and this computer is the one host there is', async () => {
    const client = await open();
    const snapshot = await client.status.snapshot({});
    expect(snapshot).toMatchObject({
      terminals: 0,
      ports: [],
      hostsOnline: 1,
      hostsTotal: 1,
    });
  });

  it('L21 §5.9.9 and L22 AC 3: usage.today and the snapshot read the same hourly rows', async () => {
    const client = await open();
    const bucket = new Date(t?.clock.now() ?? 0).toISOString().slice(0, 13);
    db().write((tx) =>
      tx.conn
        .prepare(
          `insert into usage_hourly (local_bucket, model_id, source, purpose, local_weekday, rows,
             requests, input_tokens, output_tokens, tokens_total, billed_micro, model_label)
           values (?, 'prv_1:m', 'api', 'chat', 0, 2, 2, 700, 300, 1000, 4500000, 'Model M')`,
        )
        .run(bucket),
    );
    const today = await client.usage.today({});
    expect(today).toMatchObject({
      tokens: 1_000,
      requests: 2,
      billedMicro: 4_500_000,
      equivalentMicro: 0,
    });
    expect(today.topModels).toEqual([
      {
        modelId: 'prv_1:m',
        label: 'Model M',
        tokens: 1_000,
        billedMicro: 4_500_000,
        equivalentMicro: 0,
        share: 1,
      },
    ]);
    const snapshot = await client.status.snapshot({});
    expect(snapshot).toMatchObject({
      todayTokens: 1_000,
      todayCostUsd: 4.5,
      todayEquivalentUsd: 0,
    });
  });

  it('r2 N5: wake after midnight releases yesterday’s budget hold and updates idle usage readers once', async () => {
    const client = await open();
    const [agent] = (await client.agents.list({})).items;
    if (!agent || !t) throw new Error('no Core');
    const { core, clock } = t;
    const now = clock.now();
    const bucket = new Date(now).toISOString().slice(0, 13);
    db()
      .conn.prepare(
        `insert into usage_hourly (local_bucket, agent_id, model_id, source, purpose, local_weekday,
         rows, requests, tokens_total, billed_micro)
       values (?, ?, 'prv_1:m', 'api', 'chat', 0, 1, 1, 123, 750000)`,
      )
      .run(bucket, agent.id);
    insertRun(agent.id, 'running', 1);
    const id = insertRun(agent.id, 'held', 2);
    db()
      .conn.prepare("update runs set hold_reason = 'budget', held_since = ? where id = ?")
      .run(now, id);
    const status = () => db().conn.prepare('select status from runs where id = ?').pluck().get(id);
    const changes = () =>
      db()
        .conn.prepare("select count(*) from events where name = 'budget.changed'")
        .pluck()
        .get() as number;
    const before = changes();
    const controller = new AbortController();
    const frames = await client.status.watch(
      { clientId: 'laptop', visible: true, focused: true },
      { signal: controller.signal },
    );
    try {
      const iterator = frames[Symbol.asyncIterator]();
      expect((await iterator.next()).value).toMatchObject({ full: { todayTokens: 123 } });
      expect(status()).toBe('held');
      clock.set(now + 24 * 3_600_000);
      const at = new Date(clock.now()).toISOString();
      core.bus.emit('power.resumed', { at });
      core.bus.emit('power.resumed', { at });
      expect(status()).toBe('queued');
      expect(changes()).toBe(before + 1);
      const feed = core.feed.read(0);
      expect(feed.type === 'items' && feed.items.filter((r) => r.topic === 'usage')).toHaveLength(
        1,
      );
      expect((await iterator.next()).value).toMatchObject({ patch: { todayTokens: 0 } });
      expect((await client.usage.today({})).tokens).toBe(0);
    } finally {
      controller.abort();
    }
  });

  it('L21 AC 11 / L09 §5.13: A reads the spend of the day for an agent`s budget', async () => {
    const client = await open();
    const [agent] = (await client.agents.list({})).items;
    if (!agent) throw new Error('no agent');
    t?.clock.set(Date.UTC(2026, 0, 1, 1));
    t?.clock.setZone('America/Sao_Paulo');
    // 20:30 of the same day there, and the day before in UTC. The rows may still move to the zone,
    // so the ledger has the call as well (R4665).
    const at = Date.UTC(2025, 11, 31, 23, 30);
    const bucket = '2025-12-31T20';
    db().write((tx) => {
      tx.conn
        .prepare(
          `insert into usage_events (id, at, started_at, idempotency_key, purpose, runtime, source,
             agent_id, provider_id, provider_brand, provider_label, model_id, model_slug, model_label,
             input_tokens, cost_micro, cost_source, status, local_bucket, local_weekday)
           values ('use_1', ?, ?, 'k', 'chat', 'native', 'api', ?, 'prv_1', 'openai', 'Work',
             'prv_1:m', 'm', 'M', 10, 750000, 'computed', 'ok', ?, 3)`,
        )
        .run(at, at, agent.id, bucket);
      tx.conn
        .prepare(
          `insert into usage_hourly (local_bucket, agent_id, model_id, source, purpose, local_weekday,
             rows, requests, tokens_total, billed_micro)
           values (?, ?, 'prv_1:m', 'api', 'chat', 3, 1, 1, 10, 750000)`,
        )
        .run(bucket, agent.id);
    });
    const spend = async () =>
      (await client.guardrails.budgets({ agentId: agent.id })).find((b) => b.scope === 'agent-day')
        ?.spentMicroUsd;
    expect(await spend()).toBe(750_000);
    expect((await client.usage.today({})).billedMicro).toBe(750_000);
    t?.clock.setZone('UTC');
    expect(await spend()).toBe(0);
    expect((await client.usage.today({})).billedMicro).toBe(0);
    await client.settings.set({ key: 'timezone', value: 'America/Sao_Paulo' });
    expect(await spend()).toBe(750_000);
  });

  it('L01 AC 9: without the setting, only running runs keep the computer awake', async () => {
    const client = await open();
    await client.settings.set({ key: 'keepAwake', value: false });
    const [agent] = (await client.agents.list({})).items;
    if (!agent) throw new Error('no agent');
    expect(await client.system.activity({})).toMatchObject({ runningRuns: 0, keepAwake: false });
    insertRun(agent.id, 'waiting_approval', 2);
    insertRun(agent.id, 'queued', 3);
    expect(await client.system.activity({})).toMatchObject({
      runningRuns: 0,
      waitingRuns: 1,
      queuedRuns: 1,
      keepAwake: false,
    });
    insertRun(agent.id, 'running', 1);
    t?.clock.advance(250);
    await expect
      .poll(() => bridge.calls.filter((c) => c.method === 'tray.setState').length)
      .toBeGreaterThan(0);
    const last = bridge.calls.filter((c) => c.method === 'tray.setState').at(-1);
    expect(last?.params).toMatchObject({
      activity: { runningRuns: 1, waitingRuns: 1, queuedRuns: 1, heldRuns: 0, keepAwake: true },
      killSwitchEngaged: false,
    });
    expect(await client.system.activity({})).toMatchObject({ runningRuns: 1, waitingRuns: 1 });
  });
});
