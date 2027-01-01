import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createEnvelopeSpend } from '../../hosts';
import {
  DAY,
  findIn,
  fire,
  firedBy,
  give,
  HOUR,
  indexOf,
  installRow,
  optIn,
  type Pair,
  pass,
  runsHere,
  vaultOf,
} from './m10-autonomy-fixture';
import { automationHere, ended, linked, putBack, quiet, startedBy } from './m10-alone-fixture';
import { mirrorPair, replaced, said } from './m10-mirror-fixture';

/** A host that works while its desktop is off, and what ends that (L24b §5.33). */

const TIME = { timeout: process.env['CI'] ? 120_000 : 60_000 };
const USD = 1_000_000;
const SIX_HOURS = { cron: '0 */6 * * *' };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const texts = (count: number) => Array.from({ length: count }, () => said('Quiet'));

/**
 * The computer of the host restarts: its Core dies, and the program of the boot service starts it.
 * The text is the one that the desktop shows and writes there.
 */
async function reboot(h: Pair, script: string): Promise<void> {
  const before = h.p.host;
  h.p.kill();
  const program = spawn('/bin/sh', ['-c', script], {
    env: { HOME: h.p.home, PATH: '/usr/bin:/bin' },
    stdio: 'ignore',
  });
  onTestFinished(() => void program.kill('SIGKILL'));
  await expect.poll(() => h.p.host !== before, { timeout: 8_000 }).toBe(true);
}

describe.skipIf(process.platform === 'win32')('a host while its desktop is off', TIME, () => {
  it('L24b AC 57: it fires three times, and each run is here once afterwards with what it cost', async () => {
    const h = await pair();
    const { hosts } = h.t.client;
    for (const ackVersion of [undefined, 2])
      await expect(
        hosts.setAutonomy({
          ...{ id: h.p.id, enabled: true },
          ...(ackVersion === undefined ? {} : { ackVersion }),
        }),
      ).rejects.toMatchObject({ code: 'host.autonomy_ack_required' });
    h.price(0, 5 * USD);
    await h.t.client.guardrails.setBudget({
      ...{ scope: 'workspace-month', limitMicroUsd: 20 * USD, basis: 'billable' },
    });
    await optIn(h, { envelopePct: 50 });
    const { id } = await give(h);
    await h.until(() => indexOf(h)[0]?.state).toBe('present');
    const left = () => createEnvelopeSpend(h.t.core.db)({ limitMicroUsd: 20 * USD, since: 0 });
    expect(left()).toBe(10 * USD);
    await h.load(
      Array.from({ length: 3 }, () => said('Looked', { usage: { input: 1, output: 200_000 } })),
    );
    await h.away();
    await fire(h, id, 3);
    expect(runsHere(h, id)).toEqual([]);

    // The desktop was off for these hours.
    await h.t.restart(false, { offlineMs: 3 * HOUR });
    await h.back();
    await h.until(() => runsHere(h, id)).toHaveLength(3);
    const rows = runsHere(h, id);
    expect(rows.map(({ origin, status }) => [origin, status])).toEqual(
      rows.map(() => ['host', 'success']),
    );
    expect(new Set(rows.map(({ occurrence_key: key }) => key)).size).toBe(3);
    const costs = h.t.db
      .prepare('select cost_micro from usage_events where automation_id = ?')
      .pluck();
    await h.until(() => costs.all(id)).toEqual([USD, USD, USD]);
    expect(left()).toBe(7 * USD);

    // Its key is on the host as a sealed row and nowhere else.
    expect(findIn(join(h.p.home, '.koda'), h.t.providerKey)).toEqual([]);
    expect(vaultOf(h)).toMatchObject([{ kind: 'provider', scope: JSON.stringify([id]) }]);
    expect(statSync(join(h.p.space, 'vault.key')).mode & 0o777).toBe(0o600);
  });

  it('L24b AC 59: the kill switch holds across a restart of the host, and nothing is made up after it', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    const { guardrails } = h.t.client;
    await guardrails.engageKillSwitch({});
    await h.until(() => h.linkCalls()).toContain('hostlink.killSwitch');
    const { boot } = await h.t.client.hosts.autonomyStatus({ id: h.p.id });
    await h.away();
    await quiet(h, id, 2 * HOUR);
    await reboot(h, boot?.files[0]?.text ?? '');
    await quiet(h, id, 2 * HOUR);
    expect(startedBy(h, id)).toEqual([]);
    await h.back();
    await guardrails.releaseKillSwitch({ confirm: true });
    const told = h.t.db.prepare('select kill_switch_sent from host_sync where host_id = ?').pluck();
    await h.until(() => told.get(h.p.id)).toBe('off');
    await h.load(texts(1));
    await h.away();
    // The hours that are over stay over. The next one is new.
    await quiet(h, id, 30 * 60_000);
    await fire(h, id, 1);
    expect(startedBy(h, id)).toHaveLength(1);
  });

  it('L24b AC 59, L18 AC 44: after its lease it fires nothing, and the next link lets it go on without a replay', async () => {
    const h = await pair();
    await optIn(h, { maxOfflineDays: 1 });
    const { id } = await give(h, SIX_HOURS);
    await h.load(texts(9));
    await h.away();
    await fire(h, id, 3, 6 * HOUR);
    await pass(h, 6 * HOUR);
    await quiet(h, id, 2 * DAY);
    h.t.clock.sleep(h.p.host.clock.now() - h.t.clock.now());
    await h.back();
    // The hour that was due at the end of the lease waited for this link. It works now.
    await ended(h);
    const known = startedBy(h, id).length;
    await h.until(() => runsHere(h, id)).toHaveLength(known);
    // It is no pause: nobody here has to turn it on again.
    expect(automationHere(h, id)).toEqual({ enabled: 1, paused_reason: null });
    await h.away();
    await quiet(h, id, HOUR);
    await fire(h, id, known + 1, 6 * HOUR);
    await h.back();
    await h.until(() => runsHere(h, id)).toHaveLength(known + 1);
    expect(runsHere(h, id).map(({ status }) => status)).toEqual(
      Array.from({ length: known + 1 }, () => 'success'),
    );
  });

  it('L24b AC 59: a link that stays up for longer than the lease renews it each day', async () => {
    const h = await pair();
    await optIn(h, { maxOfflineDays: 1 });
    const { id } = await give(h);
    await h.load(texts(12));
    const lease = () =>
      Number(h.host.prepare('select lease_until from link_installs').pluck().get());
    // 19 of the 24 hours are over. All of them would be thousands of steps of the clock.
    h.host.prepare('update link_installs set lease_until = lease_until - ?').run(19 * HOUR);
    h.t.db.prepare('update host_sync set reconciled_at = reconciled_at - ?').run(19 * HOUR);
    const first = lease();
    await linked(h, 6 * HOUR);
    expect(h.p.host.clock.now()).toBeGreaterThan(first);
    expect(lease() - first).toBeGreaterThanOrEqual(20 * HOUR);
    await h.until(() => startedBy(h, id).length).toBeGreaterThanOrEqual(5);
    const { hostInstall } = await h.t.client.automations.get({ id: id as never });
    expect(hostInstall).toMatchObject({ state: 'installed', desired: 'installed' });
    expect(hostInstall?.observed).toBeUndefined();
  });

  it('L24b AC 59: an order to end what the host does not know is done, and what it should have it gets again', async () => {
    const h = await pair();
    await optIn(h);
    const older = join(h.p.home, 'older.db');
    h.host.prepare('vacuum into ?').run(older);
    const [gone, kept] = [await give(h), await give(h, { name: 'Other' })];
    await h.away();
    await h.t.client.automations.uninstallFromHost({ id: gone.id as never });
    expect(installRow(h, gone.id)).toMatchObject({ uninstall_owed: 1 });
    await putBack(h, older);
    await h.back();
    await h.until(() => installRow(h, gone.id)).toBeUndefined();
    await h
      .until(() => installRow(h, kept.id))
      .toMatchObject({ state: 'installed', install_id: kept.installId, last_error: null });
    await h.until(() => h.host.prepare('select count(*) from automations').pluck().get()).toBe(1);
    // Nothing came back with it, so this computer has nothing to leave out.
    const handled = h.t.db.prepare(
      'select count(*) from automation_handled_keys where automation_id = ?',
    );
    expect(handled.pluck().get(gone.id)).toBe(0);
    h.t.clock.advance(HOUR);
    await h.until(() => runsHere(h, gone.id)).toMatchObject([{ origin: 'local' }]);
  });

  it('L18 AC 53: after a restore of this computer the host fires alone until it was asked', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    await h.load(texts(2));
    await h.away();
    await fire(h, id, 2);
    await h.t.restart('restore', { offlineMs: 2 * HOUR });
    h.t.clock.advance(3 * HOUR);
    await new Promise((done) => setImmediate(done));
    expect(runsHere(h, id)).toEqual([]);
    expect((await h.t.client.automations.get({ id: id as never })).hostInstall).toMatchObject({
      state: 'installed',
      desktopFires: false,
    });
    await h.back();
    await h.until(() => runsHere(h, id)).toHaveLength(2);
    expect(runsHere(h, id).map(({ origin }) => origin)).toEqual(['host', 'host']);
  });

  it('L18 AC 55: with a lease of two days it fires for two days, and without one it goes on', async () => {
    const h = await pair();
    await optIn(h, { maxOfflineDays: 2 });
    const { id } = await give(h, SIX_HOURS);
    await h.load(texts(24));
    await h.away();
    await fire(h, id, 7, 6 * HOUR);
    await pass(h, 1.3 * DAY);
    const inTwoDays = startedBy(h, id).length;
    expect(inTwoDays).toBeLessThanOrEqual(8);
    h.t.clock.sleep(h.p.host.clock.now() - h.t.clock.now());
    await h.back();
    await h.t.client.hosts.setAutonomy({ id: h.p.id, enabled: true, maxOfflineDays: null });
    await h
      .until(async () => {
        const { hostInstall } = await h.t.client.automations.get({ id: id as never });
        return hostInstall?.leaseEndsAt ?? null;
      })
      .toBeNull();
    await ended(h);
    await h.away();
    await fire(h, id, inTwoDays + 12, 6 * HOUR);
    expect(runsHere(h, id).filter(({ origin }) => origin === 'local')).toEqual([]);
  });

  it('L21 AC 27: the cost of a run that came before its copy counts, and one of nobody does not', async () => {
    const h = await pair();
    h.price(0, 5 * USD);
    await optIn(h);
    const { id } = await give(h);
    await h.load([said('Looked', { usage: { input: 1, output: 200_000 } })]);
    let early = 0;
    replaced(h, 'runs', 'after', async (honest, input) => {
      const answer = (await honest(input)) as { runs: { runId: string }[] };
      // The host says the cost first, and nothing of the run.
      if (answer.runs.length === 0 || (early += 1) > 1) return answer;
      return { ...answer, runs: [] };
    });
    replaced(h, 'usage', 'after', async (honest, input) => {
      const answer = (await honest(input)) as { rows: object[] };
      const [row] = answer.rows;
      const other = {
        ...{ runId: 'run_01JZ00000000000000000000ZZ', id: 'use_01JZ00000000000000000000ZZ' },
      };
      return row ? { ...answer, rows: [...answer.rows, { ...row, ...other }] } : answer;
    });
    await linked(h, HOUR);
    const rows = h.t.db.prepare(
      `select u.run_id, u.cost_micro, a.id is not null as known
         from usage_events u left join automation_runs a on a.id = u.automation_run_id`,
    );
    await h.until(() => rows.all()).toHaveLength(1);
    await h.until(() => runsHere(h, id)).toHaveLength(1);
    expect(early).toBeGreaterThan(1);
    expect(rows.all()).toEqual([{ run_id: firedBy(h, id)[0]?.run_id, cost_micro: USD, known: 1 }]);
  });

  it('L21 AC 27: an automation that was taken off an absent host still brings its three costs, once', async () => {
    const h = await pair();
    h.price(0, 5 * USD);
    await optIn(h);
    const { id } = await give(h);
    await h.load(
      Array.from({ length: 3 }, () => said('Looked', { usage: { input: 1, output: 200_000 } })),
    );
    await h.away();
    await fire(h, id, 3);
    await h.t.client.automations.uninstallFromHost({ id: id as never });
    await h.back();
    await h.until(() => installRow(h, id)).toBeUndefined();
    const rows = h.t.db.prepare(
      `select u.cost_micro, u.automation_id = ? as ours, a.id is not null as known
         from usage_events u left join automation_runs a on a.id = u.automation_run_id`,
    );
    const all = Array.from({ length: 3 }, () => ({ cost_micro: USD, ours: 1, known: 1 }));
    await h.until(() => rows.all(id)).toEqual(all);
    await h.away();
    await h.back();
    expect(rows.all(id)).toEqual(all);
  });
});
