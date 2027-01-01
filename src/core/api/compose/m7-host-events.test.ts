import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it } from 'vitest';
// eslint-disable-next-line boundaries/dependencies -- the vendor that the intake is tested with
import { fakeVendor, issue, sourceOf } from '../../work/intake/testing';
import { watchedDesktop } from './m7-host-events-fixture';
import { linearWebhook, trigger } from './m7-linear-fixture';

/**
 * An event automation on a host (L18 §5.13.3). The adapters, both intakes and both matchers are the
 * real ones, over one fake vendor.
 */

const MINUTE = 60_000;
const desktop = (options?: Parameters<typeof watchedDesktop>[1]) =>
  watchedDesktop(() => startFakeProviderServer([...defaultRoutes]), options);
type Watched = Awaited<ReturnType<typeof desktop>>;
/** What fired, by the item of the event. */
const items = (keys: readonly string[]) =>
  keys.map((key) => Number(/issue:i(\d+):/.exec(key)?.[1])).sort((a, b) => a - b);
const both = (d: Watched, id: string) => items([...d.firedHere(id), ...d.host.core.fired(id)]);

it.each([
  ['on time', 0],
  ['ahead by 4 minutes', 4 * MINUTE],
  ['behind by 4 minutes', -4 * MINUTE],
])(
  'L18 AC 39: an event automation fires each issue once over three cycles, host %s',
  async (_name, skew) => {
    const d = await desktop({ skew });
    const { host, api } = d;
    const ada = await d.agent('Ada');
    const id = await d.on('issue.created', ada);
    // Another reader keeps the intake of this computer awake.
    const other = await d.on('issue.created', ada, { name: 'Other' });
    await d.together(5 * MINUTE);
    let made = 0;
    const live = async () => {
      api.add((made += 1));
      await d.together(3 * MINUTE, MINUTE);
      api.add((made += 1));
    };
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await live();
      await d.together(3 * MINUTE, MINUTE);
      await d.install(id);
      host.cut();
      await live();
      await host.link();
      await live();
      await d.together(3 * MINUTE, MINUTE);
      host.cut();
      await live();
      await d.uninstall(id);
      await live();
      await host.link();
    }
    await live();
    await d.together(20 * MINUTE, MINUTE);
    const all = Array.from({ length: made }, (_, i) => i + 1);
    expect(items(d.firedHere(other))).toEqual(all);
    expect(both(d, id)).toEqual(all);
    expect(host.core.fired(id).length).toBeGreaterThan(9);
    expect(d.keys().map(({ via }) => via)).not.toContain('host');
  },
  90_000,
);

/** The status of an issue goes to and fro. */
const TODO = { stateId: 's2' };
const DOING = { stateId: 's3' };

it('L18 AC 63: a change that both sides saw has one key, and the next change after the return fires', async () => {
  const d = await desktop();
  const { host, api } = d;
  const ada = await d.agent('Ada');
  const issue = api.add(1);
  const id = await d.on('issue.status_changed', ada);
  const other = await d.on('issue.status_changed', ada, { name: 'Other' });
  await d.together(3 * MINUTE, MINUTE);
  await d.install(id);
  await host.link();
  host.cut();
  // The host looks after every change. This computer looks once, at the end.
  for (const to of [DOING, TODO, DOING]) {
    d.t.clock.sleep(5_000);
    host.core.x.h.clock.sleep(5_000);
    api.change(issue, to);
    await host.core.x.pass(2 * MINUTE);
  }
  await d.together(3 * MINUTE, MINUTE);
  const theirs = host.core.fired(id);
  expect(theirs).toHaveLength(3);
  expect(d.firedHere(other)).toEqual([theirs[2]]);
  expect(theirs[2]).toContain('h3-i1');
  await d.uninstall(id);
  await host.link();
  expect(d.firedHere(id)).toEqual([]);
  api.change(issue, TODO);
  await d.together(3 * MINUTE, MINUTE);
  expect(d.firedHere(id)).toHaveLength(1);
  // Taken over, both sides know the next change by the same name.
  await d.install(id);
  await host.link();
  host.cut();
  await d.together(3 * MINUTE, MINUTE);
  host.work().takeOver(id);
  api.change(issue, DOING);
  await d.together(3 * MINUTE, MINUTE);
  expect(d.firedHere(id)).toHaveLength(2);
  expect(host.core.fired(id).at(-1)).toBe(d.firedHere(id).at(-1));
  await host.link();
  await d.together(3 * MINUTE, MINUTE);
  expect(d.firedHere(id)).toHaveLength(2);
  expect(d.runs(id).at(-1)).toMatchObject({ trigger_ref: expect.stringMatching(/^host-dup:/) });
}, 60_000);

it('L18 AC 66: what a host handled is skipped for its automation alone', async () => {
  const d = await desktop();
  const { host, api, app } = d;
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const link = await app.link({ importMode: 'auto' });
  await app.twoWay(link.id);
  const a = await d.on('issue.created', ada, {
    trigger: { ...trigger(d.accountId, 'issue.created').trigger, filter: 'status:todo' },
  });
  const b = await d.on('issue.created', bob);
  await d.together(3 * MINUTE, MINUTE);
  await d.install(a);
  await host.link();
  host.cut();
  await d.uninstall(a);
  const now = d.t.clock.now();
  for (let i = 1; i <= 10; i += 1) {
    const issue = api.add(
      i,
      i % 2 === 0 ? { state: { id: 's3', name: 'In Progress', type: 'started' } } : {},
    );
    issue.comments.nodes.unshift({
      id: `note${String(i)}`,
      body: `Look at ${String(i)}`,
      createdAt: new Date(now).toISOString(),
      user: { id: 'u1', name: 'Anna' },
    });
  }
  // Only the host looks before it comes back.
  await host.core.pass(3 * MINUTE, MINUTE);
  expect(host.core.fired(a)).toHaveLength(5);
  await host.link();
  expect(d.keys().filter(({ dedup_key }) => dedup_key.endsWith(':created'))).toEqual([]);
  expect(d.handled(a).filter(({ dedup_key }) => dedup_key.endsWith(':created'))).toHaveLength(10);
  await d.together(20 * MINUTE, MINUTE);
  expect(items(d.firedHere(b))).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  expect(d.firedHere(a)).toEqual([]);
  const comments = () =>
    d.t.db
      .prepare(
        "select count(*) from task_events where code = '::comment' and external_id is not null",
      )
      .pluck()
      .get();
  await d.until(() => comments() === 10);
  expect(d.keys().every(({ via }) => via === 'poll')).toBe(true);
  api.add(11);
  await d.together(3 * MINUTE, MINUTE);
  expect(items(d.firedHere(a))).toEqual([11]);
}, 60_000);

/** ClickUp and Sentry have no id of a change: what an item is now is all that a poll can say. */
function unversioned() {
  const item = { status: 'todo', edited: 0 };
  const vendor = fakeVendor();
  const poll: typeof vendor.adapter.poll = (_resource, cursor) =>
    Promise.resolve({
      events: [issue('i1', { state: { status: item.status }, raw: { ...item } })],
      cursor: cursor ?? 'c0',
      nextPollAt: 0,
    });
  const adapter = { ...vendor.adapter, poll };
  return { item, replace: () => [sourceOf('linear', { ...vendor, adapter })] };
}

it('L18 AC 63: a change without an id that the host ran is skipped once, and the next one fires', async () => {
  const { item, replace } = unversioned();
  const d = await desktop({ replace });
  const { host } = d;
  const ada = await d.agent('Ada');
  const id = await d.on('issue.status_changed', ada);
  const other = await d.on('issue.status_changed', ada, { name: 'Other' });
  await d.together(3 * MINUTE, MINUTE);
  await d.install(id);
  await host.link();
  host.cut();
  await d.uninstall(id);
  item.status = 'doing';
  await host.core.pass(2 * MINUTE, MINUTE);
  item.edited = 1;
  await host.core.pass(2 * MINUTE, MINUTE);
  expect(host.core.fired(id)).toHaveLength(1);
  await host.link();
  expect(d.handled(id)).toMatchObject([{ form: 'value' }]);
  await d.together(3 * MINUTE, MINUTE);
  // Its key says who saw it, so it is not the one of the host, and the value is what tells.
  const [seen] = d.runs(other);
  const theirs = d.runs(id);
  expect(theirs).toMatchObject([{ origin: 'host' }]);
  expect(seen?.trigger_ref).toMatch(/^ie:linear:/);
  expect(seen?.trigger_ref).not.toBe(theirs[0]?.trigger_ref);
  expect(d.firedHere(id)).toEqual([]);
  expect(d.handled(id)).toEqual([]);
  item.status = 'todo';
  await d.together(3 * MINUTE, MINUTE);
  item.status = 'doing';
  await d.together(3 * MINUTE, MINUTE);
  expect(d.firedHere(id)).toHaveLength(2);
  expect(d.firedHere(other)).toHaveLength(3);
  expect(d.keys().map(({ via }) => via)).not.toContain('host');
}, 60_000);

it('L18 AC 63: a computer that looked after the host stopped fires the same value again', async () => {
  const { item, replace } = unversioned();
  const d = await desktop({ replace });
  const { host } = d;
  const ada = await d.agent('Ada');
  const id = await d.on('issue.status_changed', ada);
  await d.on('issue.status_changed', ada, { name: 'Other' });
  await d.together(3 * MINUTE, MINUTE);
  await d.install(id);
  await host.link();
  host.cut();
  await d.uninstall(id);
  item.status = 'doing';
  await host.core.pass(2 * MINUTE, MINUTE);
  item.status = 'todo';
  await host.core.pass(2 * MINUTE, MINUTE);
  expect(host.core.fired(id)).toHaveLength(2);
  await host.link();
  await d.together(3 * MINUTE, MINUTE);
  expect(d.firedHere(id)).toEqual([]);
  item.status = 'doing';
  await d.together(3 * MINUTE, MINUTE);
  expect(d.firedHere(id)).toHaveLength(1);
}, 60_000);

const refusal = (reason: string) => ({
  code: 'automation.not_installable',
  data: { message: { params: { reason } } },
});

it('L18 AC 41: a trigger of Koda, an account kept here and a host without autonomy are refused', async () => {
  const d = await desktop();
  const { host, t } = d;
  const ada = await d.agent('Ada');
  const inner = await d.watch(ada, {
    trigger: { kind: 'event', source: 'koda', event: 'integration.account_expired' },
  } as never);
  const id = await d.on('issue.created', ada);
  await expect(d.install(inner)).rejects.toMatchObject(refusal('desktop_events'));
  d.allow(false);
  await expect(d.install(id)).rejects.toMatchObject(refusal('integration_not_allowed_on_host'));
  d.allow(true);
  host.state.autonomous = false;
  await expect(d.install(id)).rejects.toMatchObject({ code: 'automation.host_not_autonomous' });
  await expect(
    t.client.automations.installOnHost({
      id: id as never,
      hostId: 'hst_01KDVDNA0047C4FEZDQK8YZGKX',
    }),
  ).rejects.toMatchObject({ code: 'automation.host_not_autonomous' });
  // Nothing was written for any of them.
  expect(host.records().installs.of(id)).toBeUndefined();
  expect(host.records().installs.of(inner)).toBeUndefined();
  await d.together(3 * MINUTE, MINUTE);
  d.api.add(1);
  await d.together(3 * MINUTE, MINUTE);
  expect(items(d.firedHere(id))).toEqual([1]);
});

it('L18 AC 41: a schedule of an agent that works with an account kept here is refused', async () => {
  const d = await desktop();
  const rune = await d.agent('Rune');
  await d.t.client.integrations.setAgentAccess({
    id: 'linear',
    agentId: rune as never,
    access: 'write',
    askFirst: false,
  });
  await d.t.client.integrations.setAccountAgents({
    id: 'linear',
    accountId: d.accountId,
    agentIds: [rune as never],
  });
  const id = await d.schedule(rune);
  d.allow(false);
  await expect(d.install(id)).rejects.toMatchObject(refusal('integration_not_allowed_on_host'));
  d.allow(true);
  expect(await d.install(id)).toMatchObject({ state: 'installing' });
});

it('L18 AC 58: the vendor posts to the host too, and only that registration leaves with it', async () => {
  const vendor = fakeVendor();
  const webhook = { scheme: 'linear', recorded: true, secret: 'koda', koda: true } as const;
  const d = await desktop({ replace: () => [sourceOf('linear', vendor, { webhook })] });
  const { host } = d;
  const ada = await d.agent('Ada');
  const id = await d.on('issue.created', ada);
  await d.on('issue.created', ada, { name: 'Other' });
  await linearWebhook(d.t, d.accountId);
  await d.together(3 * MINUTE, MINUTE);
  const [mine] = d.subs();
  const cursor = d.cursor();
  expect(mine).toMatchObject({ receiver: 'desktop' });
  await d.install(id);
  await d.until(() => vendor.state.hooks.size === 1);
  await d.until(() => d.subs()[1]?.['vendor_hook_id'] != null);
  expect(d.subs()).toEqual([
    mine,
    expect.objectContaining({
      receiver: `host:${host.id}`,
      resource: 'linear-team:T1',
      registration: 'koda',
      last_error: null,
    }),
  ]);
  expect([...vendor.state.hooks.values()]).toMatchObject([
    { url: expect.stringMatching(/^https:\/\/host\.example\.com\/events\//) },
  ]);
  expect(d.cursor()).toBe(cursor);
  await host.link();
  await d.uninstall(id);
  await host.link();
  await d.until(() => vendor.state.hooks.size === 0 && d.subs().length === 1);
  expect(d.subs()).toEqual([mine]);
  expect(d.cursor()).toBe(cursor);
});
