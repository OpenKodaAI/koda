import { availableParallelism } from 'node:os';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../test/fake-provider-http';
import { percentile, recordOther } from '../../test/fixtures/perf-record';
import {
  firedBy,
  give,
  optIn,
  pass,
  runsHere,
} from '../../src/core/api/compose/m10-autonomy-fixture';
import { mirrorPair, said } from '../../src/core/api/compose/m10-mirror-fixture';
import { calls, says, teamDesktop } from '../../src/core/api/compose/m7-channels-fixture';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../../src/core/api/testing';
import { createEventStore } from '../../src/core/db';
import { createProcessProbe } from '../../src/core/processes';
import { createSampler } from '../../src/core/status';
import { LARGE, seededCopy, seedTime } from '../seed';
import { observed } from './observed';

/**
 * What the reports of the milestones before had listed as "not measured" (L18 §8, L19 §8, L22 §8,
 * L25 §8). A wait on the clock of the Core counts as the time that it would take, because that clock
 * moves only when the test moves it. A time is recorded with its budget and fails nothing
 * (R4569): the report names the ones that missed.
 */

const team = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const p95 = (samples: number[]) => percentile(samples, 0.95);
const breath = () => new Promise((done) => setImmediate(done));

/** `KODA_PERF_HOST_RUNS=50` for a quick look at the test itself. */
const HOST_RUNS = Number(process.env['KODA_PERF_HOST_RUNS'] ?? 1_000);

it('L18 §8: 1,000 runs of a host come back within 5 s', async () => {
  const h = await pair();
  await optIn(h);
  // Three weeks alone, with a run in each half hour. A host does not work alone for over 30 days.
  const HALF = 1_800_000;
  const work = [
    (await give(h, { cron: '0 * * * *' })).id,
    (await give(h, { cron: '30 * * * *' })).id,
  ];
  // The script of the fake model takes this many answers.
  await h.load(
    Array.from({ length: Math.min(1_000, HOST_RUNS + 5) }, (_, n) =>
      said(`Quiet hour ${String(n)}`),
    ),
  );
  await h.away();
  const over = () =>
    work.flatMap((id) => firedBy(h, id)).filter((r) => r.run === 'completed').length;
  for (let known = over(); known < HOST_RUNS; known = over()) {
    await pass(h, HALF, HALF);
    await expect
      .poll(() => (h.p.host.clock.advance(1_000), over()), { timeout: 8_000 })
      .toBeGreaterThan(known);
  }

  const { db } = h.t.core;
  // The clock of the fixture stands still, and a slice of time would never be over.
  for (const clock of [h.t.clock, h.p.host.clock]) {
    const [now, from] = [clock.now.bind(clock), performance.now()];
    clock.now = () => now() + Math.floor(performance.now() - from);
  }
  const began = performance.now();
  let took = 0;
  const seen = await observed(db, async () => {
    await h.back();
    const done = () =>
      work
        .flatMap((id) => runsHere(h, id))
        .filter(({ status, run }) => status === 'success' && run === 'completed');
    await h.until(() => done().length).toBeGreaterThanOrEqual(HOST_RUNS);
    took = performance.now() - began;
  });
  recordOther(`L18 host sync of ${String(HOST_RUNS)} runs`, took, 'ms', 5_000);
  const held = Math.max(...seen.writes);
  recordOther('L18 host sync, longest transaction', held, 'ms', null);
  recordOther('L18 host sync, transactions', seen.writes.length, 'count', null);
});

it('L19 §8: a message in a channel is routed, and the card of a worker reaches the window', async () => {
  const d = await team();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const conversationId = (await d.channel([ada, bob])) as `cnv_${string}`;
  const { client, clock, core } = d.t;
  const routed: number[] = [];
  const cards: number[] = [];
  const stop = new AbortController();
  /** When the state of a worker was committed: real time and the clock of the Core. */
  let ended: { real: number; clock: number } | undefined;
  const { conn } = core.db;
  const over = conn.prepare("select count(*) from workers where state = 'finished'").pluck();
  let known = 0;
  core.db.observe({
    elapsed: () => performance.now(),
    statement: () => undefined,
    transaction: () => {
      const count = over.get() as number;
      if (count > known) ended = { real: performance.now(), clock: clock.now() };
      known = count;
    },
  });
  const follow = (async () => {
    const stream = await client.sessions.events({ conversationId }, { signal: stop.signal });
    for await (const item of stream) {
      if (!ended || !JSON.stringify(item).includes('"event":"finished"')) continue;
      cards.push(performance.now() - ended.real + (clock.now() - ended.clock));
      ended = undefined;
    }
  })().catch(() => undefined);
  for (let n = 0; n < 20; n++) {
    await d.t.load([
      calls(`Plan ${String(n)}`, 'channel_assign', { agentId: bob, instruction: 'Look up' }),
      says('Look up', 'Fair wind.'),
      { when: { toolResultFor: 'channel_assign' }, ...said('Bob looks.') },
    ]);
    const start = performance.now();
    await d.send(conversationId, `Plan ${String(n)} @Ada`);
    routed.push(performance.now() - start);
    await expect
      .poll(() => (clock.advance(5), cards.length), { timeout: 20_000, interval: 1 })
      .toBeGreaterThan(n);
    await d.settled();
  }
  core.db.observe(undefined);
  stop.abort();
  await follow;
  recordOther('L19 sessions.send with a mention, whole call', p95(routed), 'ms', null);
  recordOther('L19 card of a worker after its state', p95(cards), 'ms', 100);
});

it('L22 §8: one sample of the machine', async () => {
  const run = openTestCore();
  const { clock } = run;
  const owners = { running: () => [] };
  const sampler = createSampler({
    clock,
    logger: { warn: () => undefined } as never,
    probe: createProcessProbe({
      platform: process.platform,
      clock,
      runner: undefined as never,
      env: process.env,
    }),
    owners,
    app: { read: () => Promise.resolve(null) },
    corePid: process.pid,
    cores: availableParallelism,
    changed: () => undefined,
    online: () => undefined,
  });
  const used: number[] = [];
  const spent = async (work: () => unknown) => {
    const before = process.cpuUsage();
    await work();
    const { user, system } = process.cpuUsage(before);
    return (user + system) / 1_000;
  };
  // The first ones compile the code. The bar takes a sample as long as somebody looks at it.
  for (let n = 0; n < 120; n++) {
    clock.advance(2_000);
    const ms = await spent(() => sampler.once());
    if (n >= 20) used.push(ms);
  }
  expect(sampler.current()?.memoryBytes).toBeGreaterThan(0);
  sampler.stop();
  run.close();
  console.warn(`[perf] a sample: median ${percentile(used, 0.5).toFixed(1)} ms`);
  recordOther('L22 sample, processor time of the Core', p95(used), 'ms', 15);
});

let large: Awaited<ReturnType<typeof seededCopy>>;
beforeAll(async () => {
  large = await seededCopy(LARGE);
});
afterAll(() => large.cleanup());

it('L22 §8, L25 §8: the bar and a notification with W-large', async () => {
  const bridge = fakeHostBridge({
    'notify.show': () => ({ ok: true }),
    'notify.withdraw': () => ({ ok: true }),
    'os.setBadge': () => ({ ok: true }),
    'vault.anchorRead': () => ({ unsupported: true }),
  });
  const t = openTestCore({}, large.dir, {
    clockStart: seedTime(Date.now()),
    ports: { hostBridge: bridge },
  });
  const client = createInProcessClient(t.core, 'local-desktop');
  const events = createEventStore({ db: t.core.db, clock: t.clock, ids: t.ids });
  const bar: number[] = [];
  for (let n = 0; n < 40; n++) {
    t.clock.advance(1_000);
    const start = performance.now();
    await client.status.snapshot({});
    bar.push(performance.now() - start);
  }
  recordOther('L22 status.snapshot', p95(bar), 'ms', null);
  const { statements } = await observed(t.core.db, () => client.status.snapshot({}));
  const slowest = [...statements].sort((a, b) => b.ms - a.ms).slice(0, 3);
  console.warn(
    `[perf] status.snapshot: median ${percentile(bar, 0.5).toFixed(1)} ms, ${String(statements.length)} statements`,
    slowest.map(
      ({ sql, ms }) => `${ms.toFixed(1)} ms ${sql.replaceAll(/\s+/g, ' ').slice(0, 120)}`,
    ),
  );

  const shown = (method: string) => bridge.calls.filter((call) => call.method === method).length;
  const told: number[] = [];
  const badge: number[] = [];
  const waited = async (method: string, before: number, from: number, at: number) => {
    while (shown(method) === before) {
      if (t.clock.now() - at > 5_000) throw new Error(`no ${method}`);
      await breath();
      if (shown(method) === before) t.clock.advance(1);
    }
    return performance.now() - from + (t.clock.now() - at);
  };
  for (let n = 0; n < 10; n++) {
    // The limit of notifications in a minute is not what this measures.
    t.clock.advance(10 * 60_000);
    await breath();
    const before = [shown('notify.show'), shown('os.setBadge')] as const;
    const id = `apr_${String(900_000 + n).padStart(26, '0')}`;
    const [from, at] = [performance.now(), t.clock.now()];
    t.core.db.write((tx) => {
      tx.conn
        .prepare(
          `insert into approvals (id, run_id, kind, blocking, tool_name, reason_codes, details,
             options, requested_at, expires_at)
           values (?, null, 'remote_call', 0, 'x', '[]', '[]', '["allow-once","deny"]', ?, ?)`,
        )
        .run(id, at, at + 3_600_000);
      events.append(tx, {
        name: 'approval.requested',
        principal: 'system',
        payload: { approvalId: id, kind: 'remote_call', answerableBy: 'any' } as never,
      });
      t.core.feed.append(tx, [{ topic: 'conversations', entityId: null, op: 'invalidate' }]);
    });
    told.push(await waited('notify.show', before[0], from, at));
    badge.push(await waited('os.setBadge', before[1], from, at));
  }
  t.close();
  recordOther('L25 event to notify.show', p95(told), 'ms', 500);
  recordOther('L25 event to os.setBadge', p95(badge), 'ms', 100);
});
