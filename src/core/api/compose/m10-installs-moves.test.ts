import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { KodaError } from '../../kernel';
import {
  automation,
  fire,
  firedBy,
  give,
  HOUR,
  installRow,
  optIn,
  type Pair,
  runsHere,
  together,
} from './m10-autonomy-fixture';
import { mirrorPair, replaced, said } from './m10-mirror-fixture';

/** Who fires an automation while it moves between this desktop and a host (L24b §4.8). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const quiet = (count: number) => Array.from({ length: count }, () => said('Quiet'));

const at = (hour: number) => `s:${(Date.UTC(2026, 0, 1) + hour * HOUR).toString()}`;
const here = (h: Pair, id: string) =>
  runsHere(h, id)
    .filter(({ status }) => status !== 'skipped')
    .map(({ occurrence_key: key, origin, dup_of_run_id: dup }) => ({
      key,
      origin,
      dup: dup !== null,
    }));
const isOver = (h: Pair, id: string) => async () => {
  const open = () =>
    runsHere(h, id).filter(({ status }) => status !== 'success' && status !== 'skipped');
  await h.until(open).toEqual([]);
};

describe.skipIf(process.platform === 'win32')('an automation that moves', TIME, () => {
  it('L24b AC 58: each hour is fired once by one side, and twice only after "Take over now"', async () => {
    const h = await pair();
    await optIn(h);
    await h.load(quiet(12));
    const { automations } = h.t.client;
    const id = (await automation(h)) as never;
    const over = isOver(h, id);
    await h.away();
    await automations.installOnHost({ id, hostId: h.p.id });
    expect(installRow(h, id)).toMatchObject({ state: 'installing', install_sent_at: null });
    // It falls due while nobody has it for sure. This side waits, and the host makes it up.
    await together(h, 1.5 * HOUR);
    expect(here(h, id)).toEqual([]);
    await h.back();
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed' });
    await h.until(() => here(h, id)).toEqual([{ key: at(1), origin: 'host', dup: false }]);
    await over();

    // The host goes on until it hears of the removal, and this side stays quiet.
    await h.away();
    await automations.uninstallFromHost({ id });
    expect(installRow(h, id)).toMatchObject({ state: 'uninstall_owed' });
    await together(h, HOUR);
    await h.until(() => firedBy(h, id).length).toBe(2);
    expect(here(h, id)).toHaveLength(1);
    await h.back();
    await h
      .until(() => here(h, id))
      .toEqual([
        { key: at(1), origin: 'host', dup: false },
        { key: at(2), origin: 'host', dup: false },
      ]);
    await h.until(() => installRow(h, id)).toBeUndefined();
    await together(h, HOUR);
    await h.until(() => here(h, id).length).toBe(3);
    expect(here(h, id)[2]).toEqual({ key: at(3), origin: 'local', dup: false });
    await over();

    // The clock went on in steps of more than 45 s, and any of them can have ended the link.
    await h.away();
    await h.back();
    await automations.installOnHost({ id, hostId: h.p.id });
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed' });
    await h.away();
    await together(h, HOUR);
    await h.until(() => firedBy(h, id).filter(({ status }) => status === 'success').length).toBe(1);
    await h.t.client.hosts.takeOverAutomation({ automationId: id, ack: true });
    expect(installRow(h, id)).toMatchObject({ state: 'desktop', uninstall_owed: 1 });
    await together(h, HOUR);
    await h.until(() => here(h, id).length).toBe(4);
    // Nothing from before is made up here: the host had fired 4.
    expect(here(h, id)[3]).toEqual({ key: at(5), origin: 'local', dup: false });
    await h.back();
    await h.until(() => here(h, id).length).toBe(6);
    expect(here(h, id).slice(3)).toEqual([
      { key: at(4), origin: 'host', dup: false },
      { key: at(5), origin: 'local', dup: false },
      { key: at(5), origin: 'host', dup: true },
    ]);
    await h.until(() => installRow(h, id)).toBeUndefined();
    await over();
  });

  it('L24b AC 73: an install that crossed its own removal is gone after the next link', async () => {
    const h = await pair();
    await optIn(h);
    await h.load(quiet(6));
    const { automations } = h.t.client;
    // Nothing of it ever left this computer.
    const kept = (await automation(h, { name: 'Kept' })) as never;
    await h.away();
    await automations.installOnHost({ id: kept, hostId: h.p.id });
    await h.t.client.hosts.takeOverAutomation({ automationId: kept, ack: true });
    expect(installRow(h, kept)).toBeUndefined();
    expect(await h.t.client.hosts.owed({ id: h.p.id })).toMatchObject([{ uninstalls: [] }]);
    await h.back();

    // The host has it, and its answer is lost with the link.
    const id = (await automation(h, { name: 'Crossed', cron: '30 * * * *' })) as never;
    replaced(h, 'automations', 'reconcile', async (honest, input) => {
      const answer = await honest(input);
      if (!h.host.prepare('select 1 from link_installs').get()) return answer;
      h.p.server.link.cut({ refuse: true });
      throw new KodaError('host.offline');
    });
    await automations.installOnHost({ id, hostId: h.p.id });
    await h.until(() => h.p.link().state).not.toBe('linked');
    const [there] = h.host.prepare('select install_id from link_installs').pluck().all();
    expect(installRow(h, id)).toMatchObject({ state: 'installing', install_id: there });
    const { installs } = await h.t.client.hosts.autonomyStatus({ id: h.p.id });
    expect(installs).toMatchObject([{ automationId: id, installId: there, name: 'Crossed' }]);
    await h.t.client.hosts.takeOverAutomation({ automationId: id, ack: true });
    await together(h, HOUR);
    await h.until(() => firedBy(h, id).length).toBe(1);
    await h.until(() => here(h, id).length).toBe(1);
    await h.back();
    await h.until(() => installRow(h, id)).toBeUndefined();
    const wanted = () => h.host.prepare('select desired from link_installs').pluck().all();
    expect(wanted()).toEqual(['removed']);
    await h.until(() => here(h, id)).toHaveLength(2);
    expect(here(h, id)[1]).toMatchObject({ origin: 'host', dup: true });
    const { items } = await automations.runs({ id });
    const mine = items.find(({ origin }) => origin === 'local');
    expect(mine?.duplicateOf).toBeUndefined();
    expect(items.find(({ origin }) => origin === 'host')).toMatchObject({ duplicateOf: mine?.id });
    await isOver(h, id)();

    // A name that was given back is never used again.
    const tombstone = h.host.prepare('select count(*) from install_tombstones').pluck().get();
    expect(tombstone).toBe(1);
    await automations.installOnHost({ id, hostId: h.p.id });
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed' });
    expect(installRow(h, id)?.['install_id']).not.toBe(there);
    expect(wanted()).toEqual(['installed']);
  });

  it('L24b AC 74: a pause reaches the host before anything fires, and only this side ends one', async () => {
    const h = await pair();
    await optIn(h);
    await h.load(quiet(3));
    const { automations } = h.t.client;
    const { id: name } = await give(h);
    const id = name as never;
    await h.away();
    expect((await automations.setEnabled({ id, enabled: false })).value).toMatchObject({
      controlOwed: true,
    });
    expect(installRow(h, id)).toMatchObject({ state: 'installing', desired: 'paused' });
    await expect(automations.runNow({ id })).rejects.toMatchObject({ code: 'host.offline' });
    await h.back();
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed' });
    await h.away();
    const before = firedBy(h, id).length;
    await together(h, 3 * HOUR);
    expect(firedBy(h, id)).toHaveLength(before);
    await h.back();
    await automations.setEnabled({ id, enabled: true });
    await h
      .until(() => installRow(h, id))
      .toMatchObject({ state: 'installed', desired: 'installed' });
    const { value } = await automations.runNow({ id });
    await h
      .until(() => runsHere(h, id).at(-1))
      .toMatchObject({ origin: 'host', status: 'success' });
    const last = h.t.db.prepare('select cause from automation_runs where id = ?');
    expect(last.pluck().get(value.runId)).toBe('manual');

    // Five failures there stop it there, and this side takes that over.
    await h.load(Array.from({ length: 5 }, () => ({ error: { kind: 'context_length' as const } })));
    await h.away();
    await fire(h, id, before + 6);
    await together(h, 2 * HOUR);
    expect(firedBy(h, id)).toHaveLength(before + 6);
    await h.back();
    await h
      .until(() => installRow(h, id))
      .toMatchObject({
        ...{ state: 'installed', desired: 'paused', desired_reason: 'auto_pause' },
      });
    await h.load(quiet(2));
    await automations.setEnabled({ id, enabled: true });
    await h
      .until(() => installRow(h, id))
      .toMatchObject({ state: 'installed', desired: 'installed' });
    await h.away();
    await fire(h, id, before + 7);
  });

  it('L24b AC 85: a removed automation keeps every run that its host made', async () => {
    const h = await pair();
    await optIn(h);
    await h.load(quiet(3));
    const { id: name } = await give(h);
    const id = name as never;
    await h.away();
    await fire(h, id, 3);
    await h.t.client.automations.uninstallFromHost({ id });
    // What was here in the moment in which the record of the install went.
    const counted = [
      "(select count(*) from automation_runs where origin = 'host')",
      "(select count(*) from sessions where mirror_of is not null and sync_state = 'live')",
      `(select count(*) from usage_events where run_id in
         (select run_id from host_runs where kind = 'autonomous'))`,
    ];
    const { conn } = h.t.core.db;
    conn.exec(`create temp table gone (runs integer, mirrors integer, spent integer);
      create temp trigger last_look before delete on main.host_installs
        begin insert into gone select ${counted.join(', ')}; end`);
    await h.back();
    await h.until(() => installRow(h, id)).toBeUndefined();
    expect(conn.prepare('select * from gone').raw().all()).toEqual([[3, 3, 3]]);
    const counts = () => counted.map((sql) => conn.prepare(`select ${sql}`).pluck().get());
    await h.away();
    await h.back();
    expect(counts()).toEqual([3, 3, 3]);
  });
});
