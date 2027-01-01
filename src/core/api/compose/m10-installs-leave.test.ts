import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  type Pair,
  automation,
  fire,
  firedBy,
  give,
  HOUR,
  install,
  installRow,
  optIn,
  runsHere,
} from './m10-autonomy-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** Koda leaves a host that worked alone (L24b §5.23, §4.8 rule 5). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

/** What a run cost, as far as it is known here. */
const costs = (h: Pair, id: string) =>
  runsHere(h, id).filter(({ run_id: runId }) =>
    h.t.db.prepare('select 1 from usage_events where run_id = ?').get(runId),
  ).length;

/** What was here at each write, beside the folder of Koda on the host. */
function watched(h: Pair, id: string) {
  const seen: { folder: boolean; runs: number; costs: number }[] = [];
  const { db } = h.t.core;
  const write = db.write.bind(db);
  db.write = ((fn: never) => {
    const value: unknown = write(fn);
    const folder = existsSync(h.p.space);
    seen.push({ folder, runs: runsHere(h, id).length, costs: costs(h, id) });
    return value;
  }) as typeof db.write;
  return { seen, over: () => (db.write = write) };
}

/** An archived host is tried with a back-off, and nobody asks for it. */
const cleaned = (h: Pair) =>
  h
    .until(() => {
      h.t.clock.advance(1_000);
      return existsSync(h.p.space);
    })
    .toBe(false);
const hostRow = (h: Pair) =>
  h.t.db.prepare('select cleanup_pending, autonomy, core_state from hosts where id = ?');

describe.skipIf(process.platform === 'win32')('a host that worked alone and is left', TIME, () => {
  it('L24b AC 102: what it did while it was away is here before its folder goes', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    await h.load([said('One'), said('Two'), said('Three')]);
    await h.away();
    await fire(h, id, 3);
    // It was the same time for both of them.
    h.t.clock.advance(h.p.host.clock.now() - h.t.clock.now());
    const { hosts } = h.t.client;
    const { value } = await hosts.archive({ id: h.p.id });
    expect(value).toMatchObject({
      cleanup: 'pending',
      owed: { cleanupPending: true, uninstalls: [{ automationId: id }] },
    });
    expect(runsHere(h, id)).toEqual([]);
    expect(installRow(h, id)).toMatchObject({ desired: 'removed' });
    const { seen, over } = watched(h, id);
    h.p.server.link.restore();
    await cleaned(h);
    await h
      .until(() => hostRow(h).get(h.p.id))
      .toMatchObject({
        ...{ cleanup_pending: 0, autonomy: 'off', core_state: 'none' },
      });
    over();
    // Nobody ever saw the folder gone with less than all of it here.
    const after = seen.filter(({ folder }) => !folder);
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((at) => at.runs !== 3 || at.costs !== 3)).toEqual([]);
    const hour = (at: number) => `s:${(Date.UTC(2026, 0, 1) + at * HOUR).toString()}`;
    expect(
      runsHere(h, id).map((row) => [row['status'], row['origin'], row['occurrence_key']]),
    ).toEqual([1, 2, 3].map((at) => ['success', 'host', hour(at)]));
    // It is this computer's again, and goes on after the hours that the host had.
    expect(h.t.db.prepare('select count(*) from host_installs').pluck().get()).toBe(0);
    const here = () => runsHere(h, id).filter(({ origin }) => origin === 'local');
    expect(here()).toEqual([]);
    h.t.clock.advance(HOUR);
    await h.until(() => here().map(({ status }) => status)).toEqual(['success']);
  });

  it('L24b §5.23: a run of its own that is at work ends first, and what it cost is here', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    await h.load([said('Slowly', { delayMs: 24 * HOUR })]);
    await h.away();
    h.p.host.clock.advance(HOUR);
    await h.until(() => firedBy(h, id)).toMatchObject([{ run: 'running' }]);
    await h.t.client.hosts.archive({ id: h.p.id });
    h.p.server.link.restore();
    await cleaned(h);
    await h.until(() => runsHere(h, id)).toMatchObject([{ origin: 'host', run: 'cancelled' }]);
    expect(runsHere(h, id).map(({ status }) => status)).not.toContain('running');
  });

  it('L24b AC 102: an abandoned host leaves its automation here, where it fires and can go', async () => {
    const h = await pair();
    await optIn(h);
    const id = await automation(h, { cron: '0 * * * *' });
    await install(h, id);
    await h.away();
    await h.t.client.hosts.abandon({ id: h.p.id, confirm: true });
    expect(runsHere(h, id)).toEqual([]);
    h.t.clock.advance(HOUR);
    await h.until(() => runsHere(h, id)).toMatchObject([{ origin: 'local' }]);
    await h.t.client.automations.delete({ id: id as never });
    expect(h.t.db.prepare('select 1 from automations where id = ?').get(id)).toBeUndefined();
  });

  it('L24b AC 108: a copy of Koda with another name there has none of the installs', async () => {
    const h = await pair();
    await optIn(h);
    const id = await automation(h, { cron: '0 * * * *' });
    await install(h, id);
    const old = h.p.host;
    const there = () => old.core.db.conn.prepare('select desired from link_installs').pluck().all();
    await h.t.client.hosts.update({ id: h.p.id, patch: {}, resetNamespace: true });
    expect(installRow(h, id)).toBeUndefined();
    expect(await h.t.client.hosts.owed({ id: h.p.id })).toMatchObject([{ uninstalls: [] }]);
    // It fires here again, and nobody takes it from the copy that this one was made of.
    await h.load([said('Here')]);
    h.t.clock.advance(HOUR);
    await h.until(() => runsHere(h, id)).toMatchObject([{ origin: 'local' }]);
    expect(there()).toEqual(['installed']);

    const go = () => h.t.client.automations.installOnHost({ id: id as never, hostId: h.p.id });
    await expect(go()).rejects.toMatchObject({ code: 'automation.host_not_autonomous' });
    await expect(optIn(h)).rejects.toMatchObject({ code: 'host.autonomy_requires_core' });
    // The next work of the copy brings a Core of its own, and then the person can opt in again.
    await h.t.client.hosts.connect({ id: h.p.id });
    await h.send(await h.talk(), 'Go');
    await h.until(() => h.p.link().state).toBe('linked');
    await optIn(h);
    await install(h, id);
    expect(there()).toEqual(['installed']);
    expect(h.p.host).not.toBe(old);
    expect(h.host.prepare('select automation_id from link_installs').pluck().all()).toEqual([id]);
  });
});
