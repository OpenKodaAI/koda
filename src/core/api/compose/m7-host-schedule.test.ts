import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it, vi } from 'vitest';
import { teamDesktop } from './m7-channels-fixture';
import { hostDesktop, HOUR } from './m7-host-fixture';
import { device } from './m5-grants-fixture';

/**
 * A schedule on a host of its own (L18 §5.13), between the composed Core and the fake autonomous
 * host. The fake stands in for the process, the link and the tables of L24b; who fires what is
 * decided by the real code of both sides.
 */

/** Hours of two Cores, one pass of their schedulers after the other. A slow machine needs minutes. */
vi.setConfig({ testTimeout: process.env['CI'] ? 180_000 : 60_000 });

const team = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));
const desktop = (options: Parameters<typeof hostDesktop>[1] = {}) => hostDesktop(team, options);

const notes = (d: Awaited<ReturnType<typeof desktop>>) =>
  d.t.db
    .prepare(
      "select notice ->> '$.params.host' from messages where notice ->> '$.key' = 'automations.ran_on_host'",
    )
    .pluck()
    .all();

it('L18 AC 38: three runs of a host with this computer off come back once and are told once', async () => {
  const d = await desktop();
  const { t, host } = d;
  const ada = await d.agent('Ada');
  const dm = (await t.client.conversations.create({ kind: 'dm', agentIds: [ada as never] })).value;
  const id = await d.schedule(ada, {
    destination: { kind: 'conversation', label: '', conversationId: dm.id },
  });
  await expect(
    t.device(device).automations.installOnHost({ id: id as never, hostId: host.id as never }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  expect(await d.install(id)).toMatchObject({ state: 'installing', desktopFires: false });
  await host.link();
  expect((await t.client.automations.get({ id: id as never })).hostInstall).toMatchObject({
    state: 'installed',
    controlOwed: false,
  });
  host.cut();
  await host.core.pass(3 * HOUR);
  await t.restart(false, { offlineMs: 3 * HOUR });
  expect(d.runs(id)).toEqual([]);
  await expect(t.client.automations.runNow({ id: id as never })).rejects.toMatchObject({
    code: 'host.offline',
  });
  await host.link();
  const synced = d.runs(id);
  expect(synced).toMatchObject(
    Array.from({ length: 3 }, () => ({ origin: 'host', host_id: host.id, status: 'success' })),
  );
  expect(notes(d)).toEqual(['studio', 'studio', 'studio']);
  await host.link();
  expect(d.runs(id)).toHaveLength(3);
  expect(notes(d)).toHaveLength(3);
  const { value } = await t.client.automations.runNow({ id: id as never });
  await host.core.pass(60_000);
  await host.link();
  expect(d.runs(id).at(-1)).toMatchObject({ id: value.runId, origin: 'host', cause: 'manual' });
});

const HOURS = (keys: readonly string[]) => keys.map((key) => Number(key.slice(2)) / HOUR);
/** Every full hour in between, once. */
const every = (from: number, to: number) =>
  Array.from(
    { length: Math.floor(to / HOUR) - Math.floor(from / HOUR) },
    (_, i) => Math.floor(from / HOUR) + i + 1,
  );

it.each([
  ['on time', 0],
  ['ahead by 4 minutes', 4 * 60_000],
  ['behind by 4 minutes', -4 * 60_000],
])(
  'L18 AC 39: three cycles of install, link loss and return fire every hour once, host %s',
  async (_name, skew) => {
    const d = await desktop({ skew });
    const { host } = d;
    const id = await d.schedule(await d.agent('Ada'));
    const from = d.t.clock.now();
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await d.together(2 * HOUR);
      await d.install(id);
      // Nobody told the host yet, so the hour waits for it and is not fired here.
      host.cut();
      const before = d.firedHere(id).length;
      await d.together(HOUR);
      expect(d.firedHere(id)).toHaveLength(before);
      await host.link();
      await d.together(2 * HOUR);
      host.cut();
      await d.together(HOUR);
      expect(await d.uninstall(id)).toMatchObject({ state: 'uninstall_owed', desktopFires: false });
      await d.together(HOUR);
      expect(d.firedHere(id)).toHaveLength(before);
      await host.link();
      expect((await d.t.client.automations.get({ id: id as never })).hostInstall).toBeUndefined();
      expect(d.automation(id)).toMatchObject({ runs_on_host: 0 });
      expect(d.automation(id)['last_scheduled_at']).toBe(
        Math.floor((d.t.clock.now() + Math.max(0, skew)) / HOUR) * HOUR,
      );
    }
    await d.together(2 * HOUR);
    const all = [...HOURS(d.firedHere(id)), ...HOURS(host.core.fired(id))].sort((a, b) => a - b);
    expect(all).toEqual(every(from, d.t.clock.now()));
    // What the host fired is here, and nothing twice.
    await host.link();
    await d.until(() => d.runs(id).every(({ status }) => status === 'success'));
    expect(d.runs(id)).toHaveLength(all.length);
  },
);

it('L18 AC 40: after "Take over now" the next hour fires here, and no hour before it is made up', async () => {
  const d = await desktop();
  const { t, host } = d;
  const ada = await d.agent('Ada');
  const once = await d.schedule(ada);
  const many = await d.schedule(ada, {}, { missed: 'catch-up', catchUpMax: 3 });
  for (const id of [once, many]) await d.install(id);
  await host.link();
  host.cut();
  await d.together(3 * HOUR + HOUR / 2);
  for (const id of [once, many]) host.work().takeOver(id);
  await t.restart();
  const rows = (id: string) =>
    t.db
      .prepare(
        `select status, skip_reason, trigger_ref, missed_from, missed_to, missed_count,
           scheduled_at, local_occurrence, occurrence_key, dup_of_run_id, origin, id
           from automation_runs where automation_id = ? order by rowid`,
      )
      .all(id) as Record<string, unknown>[];
  for (const id of [once, many]) {
    expect(rows(id)).toEqual([
      expect.objectContaining({
        status: 'skipped',
        skip_reason: 'missed',
        missed_count: 3,
        trigger_ref: expect.stringMatching(/^takeover:\d+$/) as unknown,
      }),
    ]);
    expect(await t.client.automations.get({ id: id as never })).toMatchObject({
      hostInstall: { state: 'desktop', desktopFires: true, controlOwed: true },
    });
  }
  // Both fire the next hour, which is what the person accepted.
  await d.together(HOUR);
  expect(d.firedHere(once)).toHaveLength(1);
  const mine = rows(once)[1];
  await host.link();
  const theirs = rows(once).filter(({ origin }) => origin === 'host');
  expect(theirs).toHaveLength(4);
  expect(theirs.at(-1)).toMatchObject({
    occurrence_key: mine?.['occurrence_key'],
    scheduled_at: null,
    local_occurrence: null,
    dup_of_run_id: mine?.['id'],
    trigger_ref: `host-dup:${String(theirs.at(-1)?.['id'])}`,
  });
  // Its answer brings nothing back to life.
  await d.together(HOUR);
  expect(d.firedHere(once)).toHaveLength(2);
  expect(host.core.fired(once)).toHaveLength(4);
}, 60_000);

it('L18 AC 42: runs of an unknown automation store nothing, and those of a removed one still count', async () => {
  const d = await desktop();
  const { t, host } = d;
  const id = await d.schedule(await d.agent('Ada'));
  await d.install(id);
  await host.link();
  host.cut();
  await d.together(3 * HOUR);
  const unsent = await host.core.unsent(host.id);
  expect(unsent).toHaveLength(3);
  // Another automation of this computer that no host ever had, in the middle of the page.
  const other = await d.schedule(await d.agent('Bob'));
  const page = unsent.map((row, i) =>
    i === 1 ? { ...row, run: { ...row.run, automationId: other } } : row,
  );
  expect(() => host.work().runs(host.id, page)).toThrow(
    expect.objectContaining({ code: 'automation.not_installed' }) as Error,
  );
  const stranger = 'hst_01KDVDNA0047C4FEZDQK8YZGZZ';
  const moved = unsent.map((row) => ({ ...row, run: { ...row.run, hostId: stranger } }));
  expect(() => host.work().runs(stranger, moved)).toThrow(
    expect.objectContaining({ code: 'automation.not_installed' }) as Error,
  );
  expect(d.runs()).toEqual([]);
  expect(await d.uninstall(id)).toMatchObject({ state: 'uninstall_owed' });
  await host.link();
  expect(d.runs(id)).toHaveLength(3);
  expect(d.runs(id).every((run) => run.status === 'success')).toBe(true);
  await host.link();
  expect(d.runs(id)).toHaveLength(3);
  // The record is gone now, and with it what vouched for more.
  expect(() => host.work().runs(host.id, unsent)).toThrow(
    expect.objectContaining({ code: 'automation.not_installed' }) as Error,
  );
  await expect(d.uninstall(id)).rejects.toMatchObject({ code: 'automation.not_installed' });
  expect(
    t.db.prepare("select count(*) from kernel_meta where key like 'hosts.%'").pluck().get(),
  ).toBe(1);
}, 60_000);

it('L18 AC 44: a host that stopped at its limit goes on from the link and makes nothing up', async () => {
  const d = await desktop();
  const { host } = d;
  const id = await d.schedule(await d.agent('Ada'));
  await d.install(id);
  await host.link();
  host.cut();
  await d.together(2 * HOUR);
  host.core.stop(id, 'orphan_stopped');
  await d.together(4 * HOUR);
  expect(host.core.fired(id)).toHaveLength(2);
  await host.link();
  // It is no pause: nobody here has to turn it on again.
  expect(d.automation(id)).toMatchObject({ enabled: 1, paused_reason: null });
  await host.core.restart();
  await d.together(HOUR);
  await host.link();
  expect(d.runs(id).map((run) => run.status)).toEqual(['success', 'success', 'success']);
}, 60_000);

it('L18 AC 53: after a restore the record says who fires, until the host was asked', async () => {
  const d = await desktop();
  const { t, host } = d;
  const id = await d.schedule(await d.agent('Ada'));
  await d.install(id);
  await host.link();
  host.cut();
  await t.restart('restore', { offlineMs: 3 * HOUR });
  await host.core.pass(3 * HOUR);
  await d.together(2 * HOUR);
  expect(d.runs(id)).toEqual([]);
  expect((await t.client.automations.get({ id: id as never })).hostInstall).toMatchObject({
    state: 'installed',
    desktopFires: false,
  });
  await d.uninstall(id);
  await host.link();
  await d.together(HOUR);
  expect(d.firedHere(id)).toHaveLength(1);
  expect(host.core.fired(id)).toHaveLength(5);
}, 60_000);

it('L18 AC 54: a pause here wins over the host, and a pause there is lifted only here', async () => {
  const d = await desktop();
  const { t, host } = d;
  const [id, other] = [
    await d.schedule(await d.agent('Ada')),
    await d.schedule(await d.agent('Bob')),
  ];
  const enable = (automation: string, enabled: boolean) =>
    t.client.automations.setEnabled({ id: automation as never, enabled });
  // Both at once: it was given to the host and paused before the host heard of either.
  await d.install(other);
  expect((await enable(other, false)).value).toMatchObject({ enabled: false, controlOwed: true });
  await d.install(id);
  await host.link();
  host.cut();
  await d.together(HOUR);
  expect(host.core.fired(other)).toEqual([]);
  expect((await enable(id, false)).value).toMatchObject({ enabled: false, controlOwed: true });
  await d.together(HOUR);
  await host.link();
  await d.together(2 * HOUR);
  await host.link();
  expect(host.core.fired(id)).toHaveLength(2);
  expect(d.runs(id)).toHaveLength(2);
  // Now the host gives up by itself.
  host.core.answers.text = () => '!';
  await enable(id, true);
  await host.link();
  await d.together(6 * HOUR);
  expect(host.core.fired(id)).toHaveLength(7);
  await host.link();
  expect(d.automation(id)).toMatchObject({
    enabled: 0,
    paused_reason: 'failures',
    paused_on: `host:${host.id}`,
    consecutive_failures: 5,
  });
  await host.link();
  await d.together(HOUR);
  await host.link();
  expect(d.automation(id)).toMatchObject({ enabled: 0 });
  expect(host.core.fired(id)).toHaveLength(7);
  host.core.answers.text = () => 'Ready';
  await enable(id, true);
  await host.link();
  await d.together(HOUR);
  expect(host.core.fired(id)).toHaveLength(8);
  expect(d.firedHere(id)).toEqual([]);
}, 60_000);

it('L18 AC 55: with a lease of 2 days a host fires for 2 days, and without one it goes on', async () => {
  const d = await desktop();
  const { host } = d;
  const id = await d.schedule(await d.agent('Ada'), {}, { cron: '0 */6 * * *' });
  await d.install(id);
  host.state.leaseDays = 2;
  await host.link();
  host.cut();
  const DAY = 24 * HOUR;
  const { hostInstall } = await d.t.client.automations.get({ id: id as never });
  expect(Date.parse(hostInstall?.leaseEndsAt ?? '')).toBe(d.t.clock.now() + 2 * DAY);
  await host.core.pass(3 * DAY);
  expect(host.core.fired(id)).toHaveLength(8);
  d.t.clock.sleep(3 * DAY);
  host.state.leaseDays = null;
  await host.link();
  expect(d.automation(id)).toMatchObject({ enabled: 1 });
  host.cut();
  await host.core.pass(3 * DAY);
  expect(host.core.fired(id)).toHaveLength(20);
  expect(d.firedHere(id)).toEqual([]);
}, 60_000);

it('L18 AC 70: an hourly automation that comes back 5 hours late runs once and reports the rest', async () => {
  const d = await desktop();
  const { host } = d;
  const id = await d.schedule(await d.agent('Ada'));
  await d.install(id);
  await host.link();
  await d.together(HOUR);
  await host.link();
  host.cut();
  // The host was switched off, and only this computer went on.
  await d.uninstall(id);
  await d.pass(5 * HOUR + HOUR / 2, 60_000);
  expect(d.firedHere(id)).toEqual([]);
  await host.link();
  const rows = d.t.db
    .prepare(
      `select status, cause, missed_count, scheduled_at from automation_runs
        where automation_id = ? and origin = 'local' order by rowid`,
    )
    .all(id);
  expect(rows).toEqual([
    expect.objectContaining({ status: 'skipped', missed_count: 4 }),
    expect.objectContaining({ cause: 'catch-up', scheduled_at: d.t.clock.now() - HOUR / 2 }),
  ]);
}, 60_000);
