import type { AutomationIntakeV1 } from '@koda/contracts/link/automations';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { firedBy, install, installRow, optIn, type Pair, runsHere } from './m10-autonomy-fixture';
import { linearPair, sentryAccount, webhookPair } from './m10-installs-events-fixture';
import { replaced, said } from './m10-mirror-fixture';
import { linearWebhook } from './m7-linear-fixture';

/** An automation of events that goes to a host and comes back (L24b §5.33.4, L18 §5.13.3). */

const TIME = { timeout: 90_000 };
const MINUTE = 60_000;
const start = () => startFakeProviderServer([...defaultRoutes]);
/** What was fired, by the item of the event. */
const items = (rows: readonly Record<string, string | null>[]) =>
  rows
    .filter(({ status }) => status !== 'skipped')
    .map(({ occurrence_key: key }) => Number(/issue:i(\d+):/.exec(key ?? '')?.[1]))
    .sort((a, b) => a - b);
const created = (item: number) => `issue:i${item.toString()}:created`;
const isKnownHere = (h: Pair, key: string) =>
  h.t.db.prepare('select count(*) from event_keys where dedup_key = ?').pluck().get(key) === 1;
const handled = (h: Pair, id: string) =>
  h.t.db
    .prepare(
      `select form, dedup_key as key from automation_handled_keys where automation_id = ?
        order by dedup_key`,
    )
    .all(id);
/** What people wrote in the tracker, on the tasks here. */
const told = (h: Pair) =>
  h.t.db
    .prepare("select text from task_events where actor_kind = 'external' and text is not null")
    .pluck()
    .all();
const hooks = (h: Pair) =>
  h.t.db.prepare('select id, receiver, token, vendor_hook_id from event_subscriptions').all();
const origins = (h: Pair, id: string, item: number) =>
  runsHere(h, id)
    .filter(({ occurrence_key: key }) => key?.endsWith(created(item)))
    .map(({ origin, dup_of_run_id: dup }) => ({ origin, dup: dup !== null }))
    .sort((a, b) => Number(a.dup) - Number(b.dup));

describe.skipIf(process.platform === 'win32')('an automation of events on a host', TIME, () => {
  it('L24b AC 75: what the host handled is not fired here again, and everybody else gets it', async () => {
    const d = await linearPair(start);
    const { h, api } = d;
    const link = await d.link({ importMode: 'auto' });
    await d.twoWay(link.id);
    const [a, b] = [await d.on('A'), await d.on('B')];
    await d.both(3 * MINUTE);
    await optIn(h);
    await h.load(Array.from({ length: 6 }, () => said('Seen')));
    await install(h, a);
    await h.away();
    const at = new Date(h.t.clock.now()).toISOString();
    api.add(1).comments.nodes.unshift({
      ...{ id: 'note1', body: 'Look at it', createdAt: at, user: { id: 'u1', name: 'Anna' } },
    });
    await d.host(3 * MINUTE);
    await h.until(() => items(firedBy(h, a))).toEqual([1]);
    await h.t.client.automations.uninstallFromHost({ id: a });
    await h.back();
    await h.until(() => installRow(h, a)).toBeUndefined();
    // This desktop did not look at Linear since. Only A knows of it, and nobody else loses it.
    expect(handled(h, a)).toEqual([{ form: 'key', key: created(1) }]);
    expect(isKnownHere(h, created(1))).toBe(false);

    await d.both(5 * MINUTE);
    await h.until(() => items(runsHere(h, b))).toEqual([1]);
    expect(isKnownHere(h, created(1))).toBe(true);
    expect(origins(h, a, 1)).toEqual([{ origin: 'host', dup: false }]);
    await h.until(() => told(h)).toEqual(['Look at it']);

    api.add(2);
    await d.both(5 * MINUTE);
    await h.until(() => items(runsHere(h, b))).toEqual([1, 2]);
    await h.until(() => items(runsHere(h, a))).toEqual([1, 2]);
    expect(origins(h, a, 2)).toEqual([{ origin: 'local', dup: false }]);
    expect(items(firedBy(h, a))).toEqual([1]);
  });

  it('L24b AC 75: after "Take over now" an event of both sides is there once and its copy is marked', async () => {
    const d = await linearPair(start);
    const { h, api } = d;
    const [a, b] = [await d.on('A'), await d.on('B')];
    const hook = await linearWebhook(h.t, d.accountId);
    await d.both(3 * MINUTE);
    await optIn(h);
    await h.load(Array.from({ length: 6 }, () => said('Seen')));
    const before = hooks(h);
    await install(h, a);
    await h.away();
    api.add(1);
    await d.host(3 * MINUTE);
    await h.until(() => items(firedBy(h, a))).toEqual([1]);

    // The webhook of this desktop is still its own, so B hears of it at once.
    const issue = api.issues.get('i1');
    expect(await hook.deliver({ type: 'Issue', action: 'create', data: issue })).toBe(202);
    await h.until(() => items(runsHere(h, b))).toEqual([1]);
    expect(hooks(h)).toEqual(before);

    await h.t.client.hosts.takeOverAutomation({ automationId: a, ack: true });
    await d.both(2 * MINUTE);
    api.add(2);
    await d.both(20 * MINUTE);
    await h.until(() => items(firedBy(h, a))).toEqual([1, 2]);
    await h.until(() => items(runsHere(h, a))).toEqual([2]);
    await h.back();
    await h.until(() => installRow(h, a)).toBeUndefined();
    await h.until(() => origins(h, a, 1)).toEqual([{ origin: 'host', dup: false }]);
    await h
      .until(() => origins(h, a, 2))
      .toEqual([
        { origin: 'local', dup: false },
        { origin: 'host', dup: true },
      ]);
    expect(handled(h, a)).toEqual([1, 2].map((item) => ({ form: 'key', key: created(item) })));
    expect(items(runsHere(h, b))).toEqual([1, 2]);
  });

  it('L24b AC 75: a delivery that the host accepted is answered here as a repeat', async () => {
    const { h, id, ...d } = await webhookPair(start);
    await h.until(d.url).toMatch(/^http/);
    const mine = await d.url();
    expect(await d.send(d.here, mine, 'd0')).toMatchObject({ status: 202 });
    await h.load(Array.from({ length: 3 }, () => said('Read')));
    await install(h, id);
    await h.until(d.url).toMatch(/^https:\/\/host\.example\.com\//);
    const its = await d.url();
    await h.away();
    expect(await d.takes(d.here, mine, 'd1')).toBe(false);
    expect(await d.send(d.there, its, 'd1')).toMatchObject({ status: 202 });
    expect((await d.send(d.there, its, 'd0')).status).toBe(200);
    await h.until(() => firedBy(h, id).map(({ status }) => status)).toEqual(['success']);
    await h.t.client.automations.uninstallFromHost({ id });
    await h.back();
    await h.until(() => installRow(h, id)).toBeUndefined();
    await h.until(d.url).toBe(mine);

    const again = await d.send(d.here, mine, 'd1');
    expect(again).toEqual({ status: 200, body: { duplicate: true } });
    expect(await d.send(d.here, mine, 'd2')).toMatchObject({ status: 202 });
    await h.until(() => runsHere(h, id).length).toBe(3);
    const from = runsHere(h, id).map(
      ({ occurrence_key: key, origin }) => `${key ?? ''} ${origin ?? ''}`,
    );
    expect(from.sort()).toEqual(['w:d0 local', 'w:d1 host', 'w:d2 local']);
    expect(await d.takes(d.there, its, 'd3')).toBe(false);
  });

  it('L24b AC 91: what comes back is a key of the vendor, or the new value where there is none', async () => {
    const d = await linearPair(start);
    const { h, api } = d;
    const sentry = await sentryAccount(d);
    const [linear, resolved] = [
      await d.on('Linear', 'issue.status_changed'),
      await sentry.on('Sentry', 'issue.resolved'),
    ];
    const issue = api.add(1);
    sentry.issues.set('77', { id: '77', status: 'unresolved', at: h.t.clock.now() });
    await optIn(h);
    await h.load(Array.from({ length: 6 }, () => said('Seen')));
    await install(h, linear);
    await install(h, resolved);
    await d.both(5 * MINUTE);
    api.change(issue, { stateId: 's3' });
    sentry.issues.set('77', { id: '77', status: 'resolved', at: h.t.clock.now() });
    const changedAt = h.t.clock.now();
    await d.both(5 * MINUTE);
    for (const id of [linear, resolved])
      await h.until(() => firedBy(h, id).map(({ status }) => status)).toEqual(['success']);

    const intakes = new Map<string, AutomationIntakeV1>();
    replaced(h, 'automations', 'reconcile', async (honest, input) => {
      const answer = (await honest(input)) as { observed: { intake?: AutomationIntakeV1 }[] };
      for (const { intake } of answer.observed)
        if (intake) intakes.set(intake.automationId, intake);
      return answer;
    });
    for (const id of [linear, resolved]) {
      await h.t.client.automations.uninstallFromHost({ id });
      await h.until(() => installRow(h, id)).toBeUndefined();
    }
    const at = expect.any(Number) as number;
    // Linear names each change, so both sides call it the same.
    const [change] = issue.history.nodes as { id: string }[];
    expect(intakes.get(linear)?.handled).toEqual([
      {
        ...{ form: 'key', source: 'linear', accountId: d.accountId, at },
        dedupKey: `issue:i1:status:${change?.id ?? ''}`,
      },
    ]);
    expect(intakes.get(resolved)).toMatchObject({ firedThrough: at });
    expect(intakes.get(resolved)?.handled).toEqual([
      {
        ...{ form: 'value', source: 'sentry', accountId: sentry.accountId, at },
        ...{ itemId: '77', field: 'status', toValue: '"resolved"' },
      },
    ]);
    expect(intakes.get(resolved)?.firedThrough).toBeGreaterThan(changedAt);
    // Only what reads events has it: no run of the host and no row there holds the value.
    expect(JSON.stringify(h.host.prepare('select * from link_runs').all())).not.toContain(
      sentry.token,
    );
  });
});
