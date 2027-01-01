import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  DAY,
  firedBy,
  give,
  HOUR,
  indexOf,
  optIn,
  pass,
  type Pair,
  runsHere,
} from './m10-autonomy-fixture';
import { createEnvelopeSpend } from '../../hosts';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What a host that is alone may spend, and what the desktop says when that is used up (§5.33.7). */

const TIME = { timeout: 60_000 };
const USD = 1_000_000;
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

/**
 * Twenty dollars a month, of which the host may spend one. A million tokens cost five, so the
 * largest answer of a call still fits.
 */
async function limited() {
  const h = await pair();
  h.price(0, 5 * USD);
  await h.t.client.guardrails.setBudget({
    ...{ scope: 'workspace-month', limitMicroUsd: 20 * USD, basis: 'billable' },
  });
  await optIn(h, { envelopePct: 5 });
  const one = await give(h, { cron: '0 */6 * * *' });
  await h.until(() => indexOf(h)[0]?.state).toBe('present');
  return { h, one };
}
const costs = (dollars: number) =>
  said('Looked', { usage: { input: 1, output: dollars * 200_000 } });
const status = async (h: Pair) =>
  (await h.t.client.status.snapshot({})).autonomousHosts.find(({ hostId }) => hostId === h.p.id);
const month = async (h: Pair) =>
  (await h.t.client.guardrails.budgets({})).find(({ scope }) => scope === 'workspace-month');

/** The newest run of the host as this desktop has it. Its automation hears of it when it is over. */
const newest = (h: Pair) =>
  h.t.db
    .prepare(
      `select r.status from host_runs h join runs r on r.id = h.run_id
        where h.kind = 'autonomous' order by h.rowid desc limit 1`,
    )
    .pluck()
    .get();

/** One run uses the share up, and the next one waits. */
async function usedUp({ h, one }: Awaited<ReturnType<typeof limited>>) {
  await h.load([costs(1.2), said('With more to spend')]);
  await h.away();
  await pass(h, 6 * HOUR);
  await h.until(() => firedBy(h, one.id)[0]?.run).toBe('completed');
  await pass(h, 6 * HOUR);
  await h.until(() => firedBy(h, one.id)[1]).toMatchObject({ run: 'held', hold_reason: 'budget' });
}

describe.skipIf(process.platform === 'win32')('the share of a host that is alone', TIME, () => {
  it('L24b AC 59: a share that is used up holds the runs of the host, and a bigger one lets them go on', async () => {
    const world = await limited();
    const { h, one } = world;
    await usedUp(world);
    expect((await h.t.client.hosts.autonomyStatus({ id: h.p.id })).envelope).toMatchObject({
      workspaceMonthMicroUsd: USD,
      exhausted: false,
    });
    await h.back();
    await h.until(() => newest(h)).toBe('held');
    expect((await h.t.client.hosts.autonomyStatus({ id: h.p.id })).envelope).toMatchObject({
      exhausted: true,
    });
    expect(await status(h)).toMatchObject({ state: 'linked' });
    // The person raises it on this computer, and the host hears it at once.
    await h.t.client.hosts.setAutonomy({ id: h.p.id, enabled: true, envelopePct: 50 });
    await h.until(() => firedBy(h, one.id)[1]?.run).toBe('completed');
    await h.until(() => runsHere(h, one.id)[1]?.run).toBe('completed');
    expect((await h.t.client.hosts.autonomyStatus({ id: h.p.id })).envelope).toMatchObject({
      exhausted: false,
    });
  });

  it('counts what the host may still spend as spent here, and never twice', async () => {
    const world = await limited();
    const { h } = world;
    const spend = createEnvelopeSpend(h.t.core.db);
    const rest = () => spend({ limitMicroUsd: 20 * USD, since: 0 });
    expect(rest()).toBe(USD);
    await usedUp(world);
    await h.back();
    // The run is in the ledger now, and nothing of the share is left.
    await h.until(rest).toBe(0);
    expect((await month(h))?.spentMicroUsd).toBe(1.2 * USD);
  });
});

describe.skipIf(process.platform === 'win32')('the status bar', TIME, () => {
  it('L22 AC 25: the lease of a host counts from its last reconcile, and a used up share comes first', async () => {
    const world = await limited();
    const { h, one } = world;
    // Its share is used up. That says more than the limit, which is over later too.
    await usedUp(world);
    await h.back();
    await h.until(() => newest(h)).toBe('held');
    await h.away();
    expect(await status(h)).toMatchObject({ state: 'paused-envelope' });
    h.t.clock.sleep(31 * DAY);
    expect(await status(h)).toMatchObject({ state: 'paused-envelope' });
    await h.back();
    await h.t.client.hosts.setAutonomy({ id: h.p.id, enabled: true, envelopePct: 50 });
    await h.until(() => runsHere(h, one.id).at(-1)?.run).toBe('completed');

    const reconciled = h.t.db
      .prepare('select reconciled_at from host_sync where host_id = ?')
      .pluck();
    const at = () => reconciled.get(h.p.id) as number;
    // The link stays for a day after the reconcile, and says nothing new about the lease.
    const said = at();
    h.t.clock.advance(20 * HOUR);
    await h.away();
    h.t.db.prepare('update host_sync set reconciled_at = ? where host_id = ?').run(said, h.p.id);
    const leaseEndsAt = new Date(said + 30 * DAY).toISOString();
    h.t.clock.sleep(2 * DAY);
    expect(await status(h)).toMatchObject({ state: 'running-on-its-own', leaseEndsAt });
    // One minute before and after the end that counts from the reconcile, long before the link's.
    h.t.clock.sleep(said + 30 * DAY - h.t.clock.now() - 60_000);
    expect(await status(h)).toMatchObject({ state: 'running-on-its-own' });
    h.t.clock.advance(2 * 60_000);
    expect(await status(h)).toMatchObject({ state: 'likely-stopped-offline-limit', leaseEndsAt });
    const before = (await status(h))?.lastSyncAt;
    await h.back();
    await h.until(() => at()).toBeGreaterThan(said);
    const linked = await status(h);
    expect(linked).toMatchObject({ state: 'linked' });
    expect(Date.parse(String(linked?.lastSyncAt))).toBeGreaterThan(Date.parse(String(before)));
  });

  it('L22 AC 32: a host whose share was used up at the last sync does not run on its own, until it is raised', async () => {
    const world = await limited();
    const { h, one } = world;
    await usedUp(world);
    // Nobody told this computer yet.
    expect(await status(h)).toMatchObject({ state: 'running-on-its-own' });
    await h.back();
    await h.until(() => newest(h)).toBe('held');
    await h.away();
    expect(await status(h)).toMatchObject({ state: 'paused-envelope' });
    await h.back();
    await h.t.client.hosts.setAutonomy({ id: h.p.id, enabled: true, envelopePct: 50 });
    await h.until(() => runsHere(h, one.id).at(-1)?.run).toBe('completed');
    await h.away();
    expect(await status(h)).toMatchObject({ state: 'running-on-its-own' });
  });
});
