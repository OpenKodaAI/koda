import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createEnvelopeSpend } from '../../hosts';
import {
  DAY,
  fire,
  firedBy,
  give,
  HOUR,
  install,
  installRow,
  optIn,
  type Pair,
  runsHere,
  together,
} from './m10-autonomy-fixture';
import { automationHere, quiet, startedBy } from './m10-alone-fixture';
import { webhookPair } from './m10-installs-events-fixture';
import { mirrorPair, replaced, said } from './m10-mirror-fixture';

/** Scenario S17 of L28 §5.5: a host that runs automations on its own, and how that ends. */

const TIME = { timeout: 60_000 };
const USD = 1_000_000;
const start = () => startFakeProviderServer([...defaultRoutes]);
const pair = mirrorPair(start);
const looked = () => said('Looked', { usage: { input: 1, output: 200_000 } });

const costsOf = (h: Pair, id: string) =>
  h.t.db
    .prepare('select cost_micro from usage_events where automation_id = ?')
    .pluck()
    .all(id) as number[];
const ran = (h: Pair, id: string) => runsHere(h, id).filter(({ status }) => status !== 'skipped');

describe.skipIf(process.platform === 'win32')('host autonomy', TIME, () => {
  it('S17: a schedule and a signed delivery run with the desktop off, count once here, and end with the lease', async () => {
    const { h, id: hook, url, there, send } = await webhookPair(start);
    const { client } = h.t;
    h.price(0, 5 * USD);
    await client.guardrails.setBudget({
      ...{ scope: 'workspace-month', limitMicroUsd: 20 * USD, basis: 'billable' },
    });
    const more = { envelopePct: 50, maxOfflineDays: 1 };
    await client.hosts.setAutonomy({ id: h.p.id, enabled: true, ...more });
    const { id } = await give(h);
    await install(h, hook);
    await h.until(url).toMatch(/^https:\/\/host\.example\.com\//);
    const its = await url();
    await h.load([looked(), looked()]);

    await h.away();
    const sent = await send(there, its, 'd1');
    expect(sent).toMatchObject({ status: 202 });
    await h.until(() => firedBy(h, hook).map(({ status }) => status)).toEqual(['success']);
    await fire(h, id, 1);
    expect([ran(h, id), ran(h, hook)]).toEqual([[], []]);

    await h.t.restart(false, { offlineMs: HOUR });
    await h.back();
    const both = () => [...ran(h, id), ...ran(h, hook)];
    await h
      .until(() => both().map(({ origin, status }) => ({ origin, status })))
      .toEqual([1, 2].map(() => ({ origin: 'host', status: 'success' })));
    await h.until(() => [...costsOf(h, id), ...costsOf(h, hook)]).toEqual([USD, USD]);
    const left = () => createEnvelopeSpend(h.t.core.db)({ limitMicroUsd: 20 * USD, since: 0 });
    expect(left()).toBe(8 * USD);
    // The same pages once more change nothing.
    await h.away();
    await h.back();
    expect(both()).toHaveLength(2);
    expect(left()).toBe(8 * USD);

    // From here on nobody comes, and the lease is a day.
    await h.load(Array.from({ length: 30 }, () => said('Quiet')));
    await h.away();
    await fire(h, id, 20);
    await h.until(() => firedBy(h, id).every(({ status }) => status !== 'running')).toBe(true);
    await h.p.host.clock.sleep(DAY / 4);
    await quiet(h, id, 6 * HOUR);
    expect(automationHere(h, id)).toEqual({ enabled: 1, paused_reason: null });
  });

  it('S17a: with the host in reach it takes over once the host has let go, and the next hour runs once', async () => {
    const h = await pair();
    await optIn(h);
    await h.load(Array.from({ length: 4 }, looked));
    const { id } = await give(h);
    // The host answers only when the test lets it, so there is a time between the two.
    let answer = () => {};
    const asked = new Promise<void>((resolve) => (answer = resolve));
    let waits = false;
    replaced(h, 'automations', 'reconcile', async (honest, input) => {
      waits = true;
      await asked;
      return honest(input);
    });
    await h.t.client.automations.uninstallFromHost({ id: id as never });
    await h.until(() => waits).toBe(true);
    expect(installRow(h, id)).toMatchObject({ state: 'uninstall_owed', desired: 'removed' });
    expect(ran(h, id)).toEqual([]);
    answer();
    await h.until(() => installRow(h, id)).toBeUndefined();
    await together(h, HOUR);
    await h.until(() => ran(h, id)).toMatchObject([{ origin: 'local', status: 'success' }]);
    expect(startedBy(h, id)).toEqual([]);
    expect(copies(h, id)).toBe(0);
  });

  it('S17b: taken over with the host away, both run the next hour, and the run of the host is marked as a copy', async () => {
    const h = await pair();
    h.price(0, 5 * USD);
    await optIn(h);
    await h.load(Array.from({ length: 4 }, looked));
    const { id } = await give(h);
    await h.away();
    const { hosts } = h.t.client;
    await expect(
      hosts.takeOverAutomation({ automationId: id as never } as never),
    ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
    await hosts.takeOverAutomation({ automationId: id as never, ack: true });
    expect(ran(h, id)).toEqual([]);
    await together(h, HOUR);
    await h.until(() => ran(h, id)).toMatchObject([{ origin: 'local', status: 'success' }]);
    await h.until(() => startedBy(h, id)).toHaveLength(1);
    await h.back();
    await h.until(() => ran(h, id)).toHaveLength(2);
    const [mine, its] = ran(h, id);
    expect(its).toMatchObject({
      ...{ origin: 'host', occurrence_key: mine?.['occurrence_key'] },
      dup_of_run_id: expect.stringMatching(/^arn_/),
    });
    expect(copies(h, id)).toBe(1);
    // Each was paid, here with the answer of another model, and each counts once.
    await h.until(() => costsOf(h, id).filter((cost) => cost > 0)).toHaveLength(2);
    await h.until(() => installRow(h, id)).toBeUndefined();
    expect(automationHere(h, id)).toMatchObject({ enabled: 1 });
  });
});

/** How many runs of it say "Also ran on" a host. */
const copies = (h: Pair, id: string) =>
  h.t.db
    .prepare(
      `select count(*) from automation_runs where automation_id = ? and trigger_ref like 'host-dup:%'`,
    )
    .pluck()
    .get(id);
