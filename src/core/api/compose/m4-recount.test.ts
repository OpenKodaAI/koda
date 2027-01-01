import { existsSync, mkdirSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setImmediate as tick } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { feedSince, head } from '../../../../test/contract/behaviour-feed';
import { seedTeam, SEED_STARTERS } from '../../../../test/contract/seed';
import { tempDir } from '../../kernel/testing';
import { createInProcessClient, fakeOsUser, openTestCoreWithRestore } from '../testing';
import { desktopFixture, type Desktop } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L30 AC 2: the team seed includes the three initial storage changes before a feed baseline', async ({
  onTestFinished,
}) => {
  const home = tempDir('koda-seed-');
  onTestFinished(home.cleanup);
  let release: () => void = () => undefined;
  let reached: () => void = () => undefined;
  const measuring = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const t = await openTestCoreWithRestore({}, join(home.path, 'data'), {
    ports: { osUser: fakeOsUser({ homeDir: home.path }) },
    storage: {
      async fault(point) {
        if (point !== 'storage.recount.beforeCommit') return;
        reached();
        await gate;
      },
    },
  });
  onTestFinished(async () => {
    await t.core.drain('signal', 15000);
  });
  onTestFinished(() => release());
  t.core.markReady();
  const client = createInProcessClient(t.core);
  const baseline = seedTeam(client).then(() => head(client));
  await measuring;
  const { items } = await client.agents.list({});
  expect(items).toHaveLength(SEED_STARTERS.length);
  const before = await head(client);
  release();
  const after = await baseline;
  const measurements = await Promise.all(items.map(({ id }) => client.agents.storage({ id })));
  for (const measurement of measurements) expect(measurement.recountedAt).not.toBeNull();
  const changes = await feedSince(client, before);
  expect(changes).toHaveLength(items.length);
  for (const item of items) expect(changes).toContainEqual(['agents', item.id]);
  expect(await feedSince(client, after)).toEqual([]);
});

async function recount(t: Desktop, agentId: string) {
  const {
    value: { jobId },
  } = await t.client.storage.recount({ agentId });
  await t.waitForJob(jobId);
  return t.db
    .prepare('SELECT artifacts_bytes FROM agent_storage_usage WHERE agent_id=?')
    .pluck()
    .get(agentId);
}

it(
  'L10 §5.7 recount sees current output bytes without double charging or mixing agent folders',
  { timeout: 45_000 },
  async () => {
    const t = await desktop();
    const { agent: a } = await t.chat('North');
    const { agent: b } = await t.chat('South');
    for (const agent of [a, b]) {
      expect(agent.storage.outputDir.startsWith(t.home + sep)).toBe(true);
      mkdirSync(agent.storage.outputDir, { recursive: true });
    }
    const north = join(a.storage.outputDir, 'observations.bin');
    const south = join(b.storage.outputDir, 'observations.bin');
    writeFileSync(north, Buffer.alloc(91));
    writeFileSync(south, Buffer.alloc(43));
    expect(await recount(t, a.id)).toBe(91);
    expect(await recount(t, b.id)).toBe(43);
    writeFileSync(north, Buffer.alloc(7));
    await t.restart();
    expect(await recount(t, a.id)).toBe(7);
    expect(await recount(t, b.id)).toBe(43);
    expect(await recount(t, a.id)).toBe(7);
    const current = await t.client.agents.storage({ id: a.id, recount: true });
    expect(current).toMatchObject({
      breakdown: { artifacts: 7 },
      recountedAt: expect.any(String),
      outputDir: a.storage.outputDir,
    });
    expect(current.usedBytes).toBe(Object.values(current.breakdown).reduce((sum, n) => sum + n, 0));
  },
);

it(
  'L10 §8 allows reads while an output walk crosses the 500-entry worker batch',
  { timeout: 45_000 },
  async ({ annotate }) => {
    const t = await desktop();
    const { agent } = await t.chat();
    const root = agent.storage.outputDir;
    expect(root.startsWith(t.home + sep)).toBe(true);
    // Excluded from artifact indexing, still billable as untracked output.
    const folder = join(root, 'node_modules');
    mkdirSync(folder, { recursive: true });
    const files = 501;
    for (let index = 0; index < files; index++)
      writeFileSync(join(folder, String(index)), Buffer.alloc(64));
    const status = t.db.prepare('SELECT status FROM jobs WHERE id=?').pluck();
    const samples: number[] = [];
    let overlappingReads = 0;
    for (let run = 0; run <= 20; run++) {
      const start = performance.now();
      const {
        value: { jobId },
      } = await t.client.storage.recount({ agentId: agent.id });
      const finished = t.waitForJob(jobId);
      await tick();
      const running = status.get(jobId) === 'leased';
      expect(t.db.inTransaction).toBe(false);
      const other = await t.other.agents.get({ id: agent.id });
      if (running && status.get(jobId) === 'leased') overlappingReads++;
      await finished;
      samples.push(performance.now() - start);
      expect(other.name).toBe(agent.name);
      expect(
        t.db
          .prepare('SELECT artifacts_bytes FROM agent_storage_usage WHERE agent_id=?')
          .pluck()
          .get(agent.id),
      ).toBe(files * 64);
    }
    expect(overlappingReads).toBeGreaterThan(0);
    await annotate(
      JSON.stringify({
        files,
        overlappingReads,
        firstMs: samples[0],
        subsequentMs: samples.slice(1),
      }),
    );
  },
);

it('L10 §5.7 first read after restart hides a fresh total from a different signed output folder', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const outputDir = join(t.home, 'Koda', 'custom');
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'live'), Buffer.alloc(287));
  await t.client.agents.update({ id: agent.id, rev: agent.rev, patch: { storage: { outputDir } } });
  expect(await recount(t, agent.id)).toBe(287);
  t.db.prepare('update agents set output_dir=? where id=?').run(t.home, agent.id);
  await t.restart();
  const { storage } = await t.client.agents.get({ id: agent.id });
  expect(storage.outputDir).not.toBe(t.home);
  expect(storage.outputDir).not.toBe(outputDir);
  expect(storage).toMatchObject({ usedBytes: null, status: null });
  const verified = await t.client.agents.storage({ id: agent.id });
  expect(verified.breakdown.artifacts).toBe(0);
  expect((await t.client.agents.get({ id: agent.id })).storage.usedBytes).toBe(verified.usedBytes);
});

it.each([true, false])(
  'R513 rechecks a queued eviction after crash with changed output=%s',
  async (changed) => {
    const t = await desktop();
    const { agent } = await t.chat();
    const { id } = agent;
    const outputDir = join(t.home, 'Koda', 'custom');
    const cache = join(dirname(t.db.name), 'cache', 'agents', id);
    mkdirSync(cache, { recursive: true });
    mkdirSync(outputDir, { recursive: true });
    const limitBytes = 100 * 1024 * 1024;
    const big = join(outputDir, 'large');
    writeFileSync(big, '');
    truncateSync(big, limitBytes);
    const file = join(cache, 'preview');
    writeFileSync(file, 'cache');
    await t.client.agents.update({ id, rev: agent.rev, patch: { storage: { outputDir } } });
    await recount(t, id);
    const agentRev = (await t.client.agents.get({ id })).rev;
    await t.client.agents.update({ id, rev: agentRev, patch: { storage: { limitBytes } } });
    const prior = await t.client.agents.storage({ id, recount: true });
    expect(prior.breakdown).toMatchObject({ artifacts: limitBytes, cache: 5 });
    const job = t.db
      .prepare("select id from jobs where kind='storage.evictCache' and status='queued'")
      .pluck()
      .get();
    expect(job).toEqual(expect.any(String));
    // Simulate an invalidated signed output path while a durable eviction is outstanding.
    if (changed) t.db.prepare('update agents set output_dir=? where id=?').run(t.home, id);
    await t.restart(true);
    expect(
      t.db
        .prepare(
          "select kind from jobs where kind in ('storage.recount','storage.staleRecount','storage.evictCache') and status='queued' order by priority desc,run_at,created_at limit 1",
        )
        .pluck()
        .get(),
    ).toBe('storage.evictCache');
    await t.waitForJob(String(job));
    const current = await t.client.agents.storage({ id });
    expect(current.breakdown.artifacts).toBe(changed ? 0 : limitBytes);
    expect(existsSync(file)).toBe(changed);
    expect(current.breakdown.cache).toBe(changed ? 5 : 0);
    const cleared = await t.client.storage.clearCache({ agentId: id });
    expect(cleared.value.freedBytes).toBe(changed ? 5 : 0);
    expect(existsSync(file)).toBe(false);
  },
);
