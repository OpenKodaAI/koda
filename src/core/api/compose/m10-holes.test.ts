import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { putBack } from './m10-alone-fixture';
import {
  bundleOf,
  fire,
  firedBy,
  give,
  HOUR,
  indexOf,
  install,
  installRow,
  optIn,
  policyOf,
  runsHere,
  type Pair,
  vaultOf,
} from './m10-autonomy-fixture';
import { connectAccount, fakeIssuer, grantRows } from './m10-autonomy-grants-fixture';
import { calls } from './m10-home-fixture';
import { mirrorPair, replaced, said } from './m10-mirror-fixture';
import { KodaError } from '../../kernel';

/** The rows of the state tables that nobody looks at every day (L24b §4.2 to §4.5, §5.23, §5.28). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

const hostRow = (h: Pair) =>
  h.t.db
    .prepare('select core_state, cleanup_pending, autonomy, archived_at from hosts where id = ?')
    .get(h.p.id) as Record<string, string | number | null>;
const cursors = (h: Pair) => h.p.cores().sync.get(h.p.id);
/** What the desktop asked the host after this place. */
const since = (h: Pair, from: number) => h.linkCalls().slice(from);
/** An archived host is tried with a back-off, and nobody asks for it. */
const later = <T>(h: Pair, ask: () => T) =>
  h.until(() => {
    h.t.clock.advance(1_000);
    return ask();
  });
const sameTime = (h: Pair) => h.t.clock.sleep(h.p.host.clock.now() - h.t.clock.now());
const costs = (h: Pair) =>
  h.t.db
    .prepare('select run_id from usage_events where run_id is not null order by rowid')
    .pluck()
    .all();

/** An automation that asks a worker, as the host runs it alone. */
async function installed(h: Pair) {
  await optIn(h);
  const one = await give(h);
  await h.until(() => indexOf(h)[0]?.state).toBe('present');
  return one;
}

/** The first run of a new place: its row, its cost and its worker are all here. */
async function firstRun(h: Pair, id: string) {
  await h.load([
    calls(['delegate', { instruction: 'Look for the colour.', wait: true }]),
    said('It is green'),
    said('Thanks'),
  ]);
  await h.away();
  const [{ run_id: runId } = {}] = await fire(h, id, 1);
  const seq = h.host.prepare('select run_seq from link_runs where run_id = ?').pluck().get(runId);
  await h.back();
  await h.until(() => runsHere(h, id).map((row) => row['run_id'])).toContain(runId);
  await h.until(() => costs(h)).toContain(runId);
  const workers = h.t.db.prepare(
    `select r.kind, s.sync_state from host_runs r join sessions s on s.id = r.session_id
      where r.root_run_id = ? and r.run_id <> r.root_run_id`,
  );
  await h.until(() => workers.all(runId)).toEqual([{ kind: 'worker', sync_state: 'live' }]);
  return { runId: String(runId), seq };
}

describe.skipIf(process.platform === 'win32')('the holes of the state tables', TIME, () => {
  it('L24b AC 99: an archived host out of reach loses its installs here, and is only met to be cleaned', async () => {
    const h = await pair();
    const { id } = await installed(h);
    await h.away();
    const { value } = await h.t.client.hosts.archive({ id: h.p.id });
    expect(value).toMatchObject({ cleanup: 'pending' });
    expect(installRow(h, id)).toMatchObject({
      ...{ desired: 'removed', desired_reason: 'host_archived', uninstall_owed: 1 },
    });
    const from = h.linkCalls().length;
    h.p.server.link.restore();
    await later(h, () => existsSync(h.p.space)).toBe(false);
    await h.until(() => hostRow(h)).toMatchObject({ core_state: 'none', cleanup_pending: 0 });
    // Everything that was asked is a part of the end: nothing was sent to work there.
    expect(since(h, from).filter((name) => /runs\.(start|control)|putTemplate/.test(name))).toEqual(
      [],
    );
    // Nobody connects to it again.
    const { commands } = h.p.server.log;
    const asked = commands.length;
    for (let hour = 0; hour < 6; hour += 1) h.t.clock.advance(HOUR);
    expect(commands).toHaveLength(asked);
    expect(h.p.link().state).not.toBe('linked');
  });

  it('L24b AC 99: nothing of Koda is known to be there after "Remove" and after another name', async () => {
    const h = await pair();
    const { hosts } = h.t.client;
    expect(hostRow(h)).toMatchObject({ core_state: 'installed' });
    expect((await hosts.forget({ id: h.p.id })).value).toMatchObject({ removed: true });
    expect(h.p.core()).toEqual({ state: 'none', version: null, error: null });
    await hosts.installCore({ id: h.p.id });
    await h.until(() => hostRow(h)).toMatchObject({ core_state: 'installed' });
    await hosts.update({ id: h.p.id, patch: {}, resetNamespace: true });
    expect(h.p.core()).toEqual({ state: 'none', version: null, error: null });
  });

  it('L24b AC 99: a message whose run the host refused has failed with the word of the host', async () => {
    const h = await pair();
    const talk = await h.talk();
    replaced(h, 'runs', 'start', () => Promise.reject(new KodaError('host.run_refused' as never)));
    const { runId } = await h.send(talk, 'Work');
    await h.until(() => h.hostRun(runId)).toMatchObject({ state: 'rejected' });
    const { items } = await h.t.client.messages.list({ conversationId: talk, limit: 5 });
    expect(items.flatMap(({ pending }) => (pending ? [pending] : []))).toMatchObject([
      { state: 'failed', runId },
    ]);
  });

  it('L24b AC 99: with the kill switch a message stays here, and a stop of it leaves nothing to tell', async () => {
    const h = await pair();
    const [first, second] = [await h.talk('One'), await h.talk('Two')];
    await h.load([said('Now')]);
    await h.away();
    const { runId } = await h.send(first, 'Wait for it');
    const other = await h.send(second, 'Never mind');
    expect(h.hostRun(runId)).toMatchObject({ state: 'outbox' });
    await h.t.client.guardrails.engageKillSwitch({});
    const stored = h.t.db.prepare('select kill_engaged from guardrail_state').pluck();
    expect(stored.get()).toBe(1);

    await h.t.client.runs.stop({ runId: other.runId });
    expect(h.run(other.runId)).toMatchObject({ status: 'cancelled' });
    expect(h.hostRun(other.runId)).toMatchObject({ pending_control: null });
    expect(['ended', 'rejected']).toContain(h.hostRun(other.runId)?.['state']);
    const from = h.linkCalls().length;
    await h.back();
    for (let i = 0; i < 30; i += 1) h.t.clock.advance(1_000);
    expect(since(h, from).filter((name) => name.startsWith('hostlink.runs.st'))).toEqual([]);
    expect(h.hostRun(runId)).toMatchObject({ state: 'outbox' });
    expect(h.host.prepare('select count(*) from link_tombstones').pluck().get()).toBe(0);
    expect(h.run(runId)).toMatchObject({ status: 'paused' });
    await expect(h.t.client.runs.resume({ runId })).rejects.toMatchObject({
      code: 'guardrail.killed',
    });
    // The switch goes off, and only the person lets the run go on.
    await h.t.client.guardrails.releaseKillSwitch({ confirm: true });
    for (let i = 0; i < 30; i += 1) h.t.clock.advance(1_000);
    expect(h.run(runId)).toMatchObject({ status: 'paused' });
    await h.t.client.runs.resume({ runId });
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(h.hostRunsOf(other.runId)).toEqual([]);
  });

  it('L24b AC 101: a new place on the host is read from its beginning, and is stopped before it works', async () => {
    const h = await pair();
    const { id } = await installed(h);
    const { guardrails, hosts } = h.t.client;
    h.t.core.db.write((tx) =>
      h.p.cores().sync.set(tx, h.p.id, { runs_cursor: 500, deferred_acked_seq: 9 }),
    );
    await guardrails.engageKillSwitch({});
    await h.until(() => cursors(h).kill_switch_sent).toBe('engaged');
    expect((await hosts.forget({ id: h.p.id })).value).toMatchObject({ removed: true });
    expect(existsSync(h.p.space)).toBe(false);
    await h.until(() => installRow(h, id)).toBeUndefined();

    await hosts.installCore({ id: h.p.id });
    await h.until(() => h.p.link().state).toBe('linked');
    await h.p.cores().current(h.p.id)!.ready;
    const asked = h.linkCalls().filter((name) => name.startsWith('hostlink.'));
    expect(asked.slice(0, 2)).toEqual(['hostlink.hello', 'hostlink.killSwitch']);
    expect(cursors(h)).toMatchObject({
      ...{ runs_cursor: 0, deferred_acked_seq: 0, usage_cursor: null, automation_cursor: null },
    });
    await guardrails.releaseKillSwitch({ confirm: true });
    await h.until(() => cursors(h).kill_switch_sent).toBe('off');
    await optIn(h);
    await install(h, id);
    await h.until(() => vaultOf(h)).toHaveLength(1);
    expect(await firstRun(h, id)).toMatchObject({ seq: 1 });
  });

  it('L24b AC 101: an older copy of the same place is read from its beginning too', async () => {
    const h = await pair();
    await optIn(h);
    const older = join(h.p.home, 'older.db');
    h.host.prepare('vacuum into ?').run(older);
    const { id } = await give(h);
    await h.until(() => vaultOf(h)).toHaveLength(1);
    await h.load([said('Quiet')]);
    await h.away();
    await fire(h, id, 1);
    await h.back();
    await h.until(() => runsHere(h, id)).toHaveLength(1);
    const before = cursors(h);
    expect(before.runs_cursor).toBeGreaterThan(0);
    await putBack(h, older);
    await h.back();
    const from = cursors(h);
    expect(from.remote_data_dir_id).toBe(before.remote_data_dir_id);
    expect(from.runs_cursor).toBe(0);
    await h.until(() => vaultOf(h)).toHaveLength(1);
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed', last_error: null });
    expect(await firstRun(h, id)).toMatchObject({ seq: 1 });
    expect(runsHere(h, id)).toHaveLength(2);
  });

  it('L24b AC 103: turned off without a link, the host first gives back what it did and then loses the rest', async () => {
    const issuer = fakeIssuer({ revocation: 'endpoint' });
    const { connections } = issuer;
    const h = await pair({ desktop: { connections }, host: { overrides: { connections } } });
    await optIn(h);
    const accountId = await connectAccount(h);
    const [account, agentId] = ['gitlab', h.agentId as `agt_${string}`];
    const { hosts, integrations } = h.t.client;
    await integrations.setAgentAccess({ id: account, agentId, access: 'read', askFirst: false });
    await integrations.setAccountAgents({ id: account, accountId, agentIds: [agentId] } as never);
    await integrations.authorizeHost({ id: account, accountId, hostId: h.p.id } as never);
    const all = [await give(h), await give(h, { name: 'Other' })];
    await h.until(() => indexOf(h).map(({ state }) => state)).toEqual(['present', 'present']);
    await h.until(() => grantRows(h)[0]?.status).toBe('active');
    const bundle = await bundleOf(h);
    // A host that still has one of them does not turn itself off.
    const { call } = h.p.cores().current(h.p.id)!;
    await expect(
      call.hostlink.autonomy.set({
        ...{ enabled: false, orphanAfterMs: null, policy: policyOf(bundle, h.t.clock.now() + 1) },
        envelope: { agentDay: {}, workspaceMonth: 0 },
      }),
    ).rejects.toMatchObject({ code: 'host.installs_remain' });

    await h.load(['One', 'Two', 'Three', 'Four'].map((word) => said(word)));
    await h.away();
    for (const { id } of all) await fire(h, id, 1);
    const done = all.map(({ id }) => firedBy(h, id).length);
    await hosts.setAutonomy({ id: h.p.id, enabled: false });
    const [owed] = await hosts.owed({ id: h.p.id });
    expect(owed?.uninstalls.map(({ automationId }) => automationId).sort()).toEqual(
      all.map(({ id }) => id).sort(),
    );
    expect(owed?.vaultRefs.map(({ kind }) => kind)).toContain('provider');
    // Its permission ended at the vendor at once, so nobody owes it any more.
    expect(owed?.oauthGrants).toEqual([]);
    expect(issuer.ended()).toEqual([`host:${h.p.id}`]);

    sameTime(h);
    const from = h.linkCalls().length;
    await h.back();
    await h.until(() => vaultOf(h)).toEqual([]);
    const asked = since(h, from);
    const at = (name: string) => asked.indexOf(`hostlink.${name}`);
    expect(at('automations.reconcile')).toBeGreaterThan(0);
    // The policy goes before, with "on". The last one says "off".
    const off = asked.lastIndexOf('hostlink.autonomy.set');
    expect(off).toBeGreaterThan(at('automations.reconcile'));
    expect(at('vault.delete')).toBeGreaterThan(off);
    for (const [n, { id }] of all.entries()) {
      await h.until(() => installRow(h, id)).toBeUndefined();
      await h.until(() => runsHere(h, id)).toHaveLength(done[n] ?? 0);
      for (const run of runsHere(h, id))
        expect(run).toMatchObject({ origin: 'host', status: 'success' });
    }
    expect(existsSync(join(h.p.space, 'vault.key'))).toBe(false);
    expect(grantRows(h)).toMatchObject([{ status: 'revoked', revoke_secret_ref: null }]);
    expect(await hosts.owed({})).toEqual([]);
  });

  it('L24b §5.23: a cut before the folder goes and one right after it lose nothing', async () => {
    const h = await pair();
    const { id } = await installed(h);
    await h.load([said('One'), said('Two')]);
    await h.away();
    await fire(h, id, 2);
    sameTime(h);
    // Another desktop has a place there, and the person has a folder that Koda did not make.
    const [other, own] = [join(h.p.space, '../someone-else'), join(h.p.home, '.koda/n/notes')];
    for (const folder of [other, own]) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'mine'), 'mine');
    }
    // The removal takes a moment there, in which this test can act.
    const marks = { gone: join(h.p.home, '../gone') };
    writeFileSync(
      join(h.p.home, '../bin/rm'),
      `#!/bin/sh\n/bin/rm "$@"; end=$?\n[ -e '${h.p.space}' ] || [ -e '${marks.gone}' ] || { : > '${marks.gone}'; sleep 2; }\nexit $end\n`,
      { mode: 0o755 },
    );

    // Before: the runs are here, and the link breaks.
    const { db } = h.t.core;
    const write = db.write.bind(db);
    let cut = false;
    db.write = ((fn: never) => {
      const value: unknown = write(fn);
      if (!cut && runsHere(h, id).length === 2) {
        cut = true;
        h.p.server.link.cut({ refuse: true });
      }
      return value;
    }) as typeof db.write;
    h.p.server.link.restore();
    await h.t.client.hosts.connect({ id: h.p.id }).catch(() => undefined);
    const asked = h.t.client.hosts.forget({ id: h.p.id });
    await h.until(() => cut).toBe(true);
    db.write = write;
    await later(h, () => h.p.link().state).not.toBe('linked');
    expect(existsSync(h.p.space)).toBe(true);
    let answered = false;
    void asked.finally(() => (answered = true)).catch(() => undefined);
    await later(h, () => answered).toBe(true);
    expect(hostRow(h)).toMatchObject({ cleanup_pending: 1 });

    // Right after: the folder is gone, and this computer does not hear it.
    h.p.server.link.restore();
    const again = h.t.client.hosts.connect({ id: h.p.id }).catch(() => undefined);
    await later(h, () => existsSync(marks.gone)).toBe(true);
    h.p.server.link.cut({ refuse: true });
    await later(h, () => h.p.link().state).not.toBe('linked');
    await again;
    expect(existsSync(h.p.space)).toBe(false);
    expect(hostRow(h)).toMatchObject({ cleanup_pending: 1 });
    h.p.server.link.restore();
    // It has lost what the last connection was for, and somebody opens another one.
    let tries: Promise<unknown> | undefined;
    await later(h, () => {
      tries ??= h.t.client.hosts
        .connect({ id: h.p.id })
        .catch(() => undefined)
        .finally(() => (tries = undefined));
      return hostRow(h)['cleanup_pending'];
    }).toBe(0);
    expect(hostRow(h)).toMatchObject({ core_state: 'none' });
    expect(runsHere(h, id).map(({ status }) => status)).toEqual(['success', 'success']);
    expect(costs(h)).toHaveLength(2);
    for (const folder of [other, own]) expect(existsSync(join(folder, 'mine'))).toBe(true);
  });
});
