import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  automation,
  DAY,
  fire,
  give,
  HOUR,
  installRow,
  optIn,
  type Pair,
  runsHere,
} from './m10-autonomy-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What this desktop shows of a host that works alone, and how it finds it again (L22 §5.8). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

const status = (h: Pair) => h.t.client.status.snapshot({});
const reconciledAt = (h: Pair) =>
  h.t.db
    .prepare('select reconciled_at from host_sync where host_id = ?')
    .pluck()
    .get(h.p.id) as number;

describe.skipIf(process.platform === 'win32')('a host that works alone', TIME, () => {
  it('L22 AC 26: a pause is owed until the host heard it, and the lease ends two days after the last word', async () => {
    const h = await pair();
    await optIn(h, { maxOfflineDays: 2 });
    const { id } = await give(h);
    const host = { hostId: h.p.id, name: expect.any(String) as string };
    await h.until(() => h.p.cores().current(h.p.id)).toBeDefined();
    expect(await status(h)).toMatchObject({
      guardrails: { owedOnHosts: [] },
      autonomousHosts: [{ ...host, state: 'linked', installed: 1 }],
    });
    await h.away();
    const { automations } = h.t.client;
    await automations.setEnabled({ id: id as never, enabled: false });
    const leaseEndsAt = new Date(reconciledAt(h) + 2 * DAY).toISOString();
    expect(await status(h)).toMatchObject({
      guardrails: { owedOnHosts: [{ ...host, what: 'pause', count: 1 }] },
      autonomousHosts: [{ ...host, state: 'running-on-its-own', installed: 0, leaseEndsAt }],
    });
    expect(await h.t.client.hosts.owed({ id: h.p.id })).toMatchObject([
      { pausesOwed: 1, controlsOwed: 0 },
    ]);
    const shown = async () => (await automations.get({ id: id as never })).hostInstall;
    const lastSyncAt = new Date(reconciledAt(h)).toISOString();
    const now = new Date(h.t.clock.now()).toISOString();
    const waiting = { controlOwed: true, owedSince: now, lastSyncAt };
    expect(await shown()).toMatchObject(waiting);
    h.t.db
      .prepare('update host_installs set last_error = ? where automation_id = ?')
      .run('host.disk_full', id);
    expect(await shown()).toMatchObject({ ...waiting, error: 'host.disk_full' });
    await h.back();
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed', desired: 'paused' });
    expect(await shown()).toMatchObject({ controlOwed: false });
    expect(await shown()).not.toHaveProperty('owedSince');
    expect(await shown()).not.toHaveProperty('error');
    expect(await status(h)).toMatchObject({ guardrails: { owedOnHosts: [] } });

    // Longer than it may go on by itself, with something to do.
    await automations.setEnabled({ id: id as never, enabled: true });
    await h.until(() => installRow(h, id)).toMatchObject({ desired: 'installed', owed_at: null });
    await h.away();
    h.t.clock.advance(2 * DAY + HOUR);
    expect(await status(h)).toMatchObject({
      autonomousHosts: [{ ...host, state: 'likely-stopped-offline-limit', installed: 1 }],
    });
    await h.back();
    const { items } = await h.t.client.inbox.list({ filter: 'all' });
    const title = { key: 'inbox.host_autonomy_resumed', params: { host: expect.any(String) } };
    expect(items.map((item) => item.title)).toContainEqual(title);
  });

  it('L24b §5.11: is asked again after a start and for each order, and left alone when nothing is there', async () => {
    const h = await pair();
    // Nothing else keeps the connection.
    h.t.db.prepare('update hosts set keep_connected = 0').run();
    await optIn(h);
    const { id } = await give(h);
    await h.load([said('All quiet'), said('Still quiet')]);
    await h.away();
    await fire(h, id, 1);
    h.p.server.link.restore();
    await h.t.restart();
    // Nobody opened anything of this host.
    await h.until(() => runsHere(h, id).length).toBe(1);

    // The person closed the connection, and wants something else of the host.
    await h.t.client.hosts.disconnect({ id: h.p.id });
    await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
    await h.t.client.automations.uninstallFromHost({ id: id as never });
    await h.until(() => installRow(h, id)).toBeUndefined();

    await h.t.client.hosts.setAutonomy({ id: h.p.id, enabled: false });
    const told = h.t.db.prepare('select autonomy_sent from host_sync where host_id = ?').pluck();
    await h.until(() => told.get(h.p.id)).toBeNull();
    await h.t.client.hosts.disconnect({ id: h.p.id });
    await h.t.restart();
    await automation(h);
    for (let i = 0; i < 20; i += 1) {
      h.t.clock.advance(1_000);
      await new Promise((done) => setImmediate(done));
    }
    expect(h.p.link().state).toBe('absent');
  });
});
