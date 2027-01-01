import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  alone,
  automation,
  bundleOf,
  findIn,
  fire,
  firedBy,
  give,
  HOUR,
  indexOf,
  optIn,
  pass,
  vaultOf,
} from './m10-autonomy-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** "Run on its own" from the desktop (L24b §5.33). */

const TIME = { timeout: 30_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const keyFile = (h: Awaited<ReturnType<typeof pair>>) => join(h.p.space, 'vault.key');

describe.skipIf(process.platform === 'win32')('a host that runs on its own', TIME, () => {
  it('L24b AC 40: without "Run on its own" nothing is on the host and nothing fires there', async () => {
    const h = await pair();
    const bundle = await bundleOf(h);
    const { db } = h.t.core;
    const [ref] = bundle.credentialRefs;
    // Even a record that asks for a credential sends none before the person agreed.
    db.write((tx) =>
      alone(h).vault.want(tx, h.p.id, [
        { ref: ref!.ref, kind: 'provider', scope: ['aut_01ARZ3NDEKTSV4RRFFQ69G5FAV'] },
      ]),
    );
    const id = await automation(h);
    const install = () => h.t.client.automations.installOnHost({ id: id as never, hostId: h.p.id });
    await expect(install()).rejects.toMatchObject({ code: 'automation.host_not_autonomous' });
    await h.away();
    await h.back();
    // No automation there needs it, so the first link already takes it from the list.
    expect(indexOf(h)).toMatchObject([{ state: 'delete_owed' }]);
    expect(vaultOf(h)).toEqual([]);
    expect(existsSync(keyFile(h))).toBe(false);
    await h.away();
    await pass(h, 3 * HOUR);
    for (const table of ['automations', 'automation_runs', 'link_installs', 'host_vault'])
      expect(h.host.prepare(`select count(*) from ${table}`).pluck().get(), table).toBe(0);
    expect(h.linkCalls().filter((name) => /autonomy|vault/.test(name))).toEqual([]);
  });

  it('asks for both statements, and only a host with a Core can do it', async () => {
    const h = await pair();
    const { hosts } = h.t.client;
    const set = (more: object) => hosts.setAutonomy({ id: h.p.id, enabled: true, ...more });
    await expect(set({})).rejects.toMatchObject({ code: 'host.autonomy_ack_required' });
    await expect(set({ ackVersion: 2 })).rejects.toMatchObject({
      code: 'host.autonomy_ack_required',
    });
    await expect(set({ ackVersion: 1, orphanDays: null })).rejects.toMatchObject({
      code: 'host.autonomy_ack_required',
    });
    const { value } = await set({
      ...{ ackVersion: 1, orphanDays: null, orphanAckVersion: 1, envelopePct: 50 },
    });
    expect(value).toMatchObject({ autonomy: { enabled: true, installs: 0 }, envelopePct: 50 });
    // What holds already is not asked again when something else changes.
    expect((await set({ maxOfflineDays: 7 })).value).toMatchObject({ envelopePct: 50 });
    h.t.db.prepare("update hosts set mode = 'agentless', autonomy = 'off'").run();
    await expect(set({ ackVersion: 1 })).rejects.toMatchObject({
      code: 'host.autonomy_requires_core',
    });
  });

  it('sends the share of the budgets again when a budget changes', async () => {
    const h = await pair();
    await optIn(h);
    await give(h);
    const held = () =>
      JSON.parse(
        h.host
          .prepare("select value from autonomy_state where key = 'envelope'")
          .pluck()
          .get() as string,
      ) as { agentDay: Record<string, number>; workspaceMonth: number };
    const { guardrails } = h.t.client;
    const set = (limitMicroUsd: number) =>
      guardrails.setBudget({
        ...{ scope: 'agent-day', agentId: h.agentId, limitMicroUsd },
        ...{ limitTokens: null, basis: 'billable', warnRatio: 0.8, enabled: true },
      } as never);
    await set(10_000_000);
    await h.until(() => held().agentDay[h.agentId]).toBe(2_000_000);
    await set(5_000_000);
    await h.until(() => held().agentDay[h.agentId]).toBe(1_000_000);
    expect(held().workspaceMonth).toBe(0);
  });

  it('gives the host its keys, and takes them back when it is turned off', async () => {
    const h = await pair();
    await optIn(h);
    const one = await give(h);
    await h.until(() => indexOf(h).map(({ state }) => state)).toEqual(['present']);
    expect(vaultOf(h)).toMatchObject([{ kind: 'provider', scope: JSON.stringify([one.id]) }]);
    expect(findIn(h.p.space, h.t.providerKey)).toEqual([]);
    await h.away();
    await h.t.client.hosts.setAutonomy({ id: h.p.id, enabled: false });
    expect(await h.t.client.hosts.owed({})).toMatchObject([
      { hostId: h.p.id, uninstalls: [{ automationId: one.id }], vaultRefs: [{ kind: 'provider' }] },
    ]);
    await h.back();
    // The host gives the automation back first, and then what that needed.
    await h.until(() => existsSync(keyFile(h))).toBe(false);
    await h.until(() => indexOf(h)).toEqual([]);
    expect([vaultOf(h), indexOf(h), await h.t.client.hosts.owed({})]).toEqual([[], [], []]);
    const calls = h.linkCalls().filter((name) => /autonomy|vault\.delete/.test(name));
    expect(calls.slice(-2)).toEqual(['hostlink.autonomy.set', 'hostlink.vault.delete']);
  });

  it('keeps the Koda of a host that still holds something of this computer', async () => {
    const h = await pair();
    await optIn(h);
    await give(h);
    await h.until(() => indexOf(h).map(({ state }) => state)).toEqual(['present']);
    const { hosts } = h.t.client;
    const leave = () => hosts.update({ id: h.p.id, patch: { mode: 'agentless' } });
    await expect(leave()).rejects.toMatchObject({ code: 'host.autonomy_on' });
    await h.away();
    await hosts.setAutonomy({ id: h.p.id, enabled: false });
    // Without the link to its Core nothing would ever take the key back.
    await expect(leave()).rejects.toMatchObject({ code: 'host.autonomy_on' });
    await h.back();
    await h.until(() => indexOf(h)).toEqual([]);
    expect((await leave()).value).toMatchObject({ mode: 'agentless' });
  });

  it('L24b AC 64, L03 AC 31: a key file that others can read stops the credentials until the person opts in again', async () => {
    const h = await pair();
    await optIn(h);
    const one = await give(h);
    await h.until(() => indexOf(h)[0]?.state).toBe('present');
    const before = readFileSync(keyFile(h));
    await h.away();
    chmodSync(keyFile(h), 0o644);
    await pass(h, HOUR);
    await expect
      .poll(() => (h.p.host.clock.advance(1_000), firedBy(h, one.id)[0]?.hold_reason), {
        timeout: 8_000,
      })
      .toBe('credentials');
    const sent = () => h.linkCalls().filter((name) => name === 'hostlink.vault.put').length;
    const puts = sent();
    for (let time = 0; time < 2; time += 1) {
      await h.back();
      expect(h.p.link().state).toBe('linked');
      expect(sent()).toBe(puts);
      expect(indexOf(h)).toMatchObject([{ state: 'put_owed' }]);
      if (time === 0) await h.away();
    }
    const [shown] = (await h.t.client.hosts.list({})).filter(({ id }) => id === h.p.id);
    expect(shown?.error).toEqual({ key: 'vault.key_file_insecure' });
    // A run of the desktop does not read that vault.
    await h.load([said('From the desk'), said('By itself'), said('And more')]);
    const conversationId = await h.talk('Meanwhile');
    await h.ask(conversationId, 'Go on');
    await h.t.client.hosts.setAutonomy({ id: h.p.id, enabled: true });
    await h.until(() => indexOf(h)[0]?.state).toBe('present');
    expect(readFileSync(keyFile(h)).equals(before)).toBe(false);
    await h.until(() => firedBy(h, one.id)[0]?.run).toBe('completed');
    expect(findIn(h.p.space, h.t.providerKey)).toEqual([]);
  });

  it('L24b AC 65: the host has the new policy before runs and installs', async () => {
    const h = await pair();
    await optIn(h);
    const one = await give(h);
    await h.until(() => indexOf(h)[0]?.state).toBe('present');
    await h.away();
    const agent = await h.t.client.agents.get({ id: h.agentId });
    expect(agent.permissions.mode).toBe('ask');
    await h.t.client.agents.update({
      ...{ id: h.agentId, rev: agent.rev, patch: { permissions: { mode: 'plan' } } },
    } as never);
    await h.load([said('Under the new rules'), said('And again')]);
    const conversationId = await h.talk('Waiting');
    await h.send(conversationId, 'When you are back');
    const known = h.linkCalls().length;
    await h.back();
    await h.until(() => h.linkCalls().slice(known)).toContain('hostlink.runs.start');
    const calls = h.linkCalls().slice(known);
    const at = (name: string) => calls.indexOf(name);
    expect(at('hostlink.autonomy.set')).toBeGreaterThan(at('hostlink.hello'));
    expect(at('hostlink.autonomy.set')).toBeLessThan(at('hostlink.runs.start'));
    expect(at('hostlink.autonomy.set')).toBeLessThan(at('hostlink.vault.list'));
    await h.away();
    const [run] = await fire(h, one.id, 1);
    const bundle = JSON.parse(
      h.host
        .prepare('select bundle_json from link_runs where run_id = ?')
        .pluck()
        .get(run!.run_id) as string,
    ) as { guardrails: { permissions: { mode: string } } };
    expect(bundle.guardrails.permissions.mode).toBe('plan');
  });

  it('L24b AC 82, L03 AC 40: a vault that does not open is filled again without a person', async () => {
    const h = await pair();
    await optIn(h);
    const one = await give(h);
    await h.until(() => indexOf(h)[0]?.state).toBe('present');
    await h.away();
    // An older copy of the database: what it holds was closed with a key that is gone.
    h.host.prepare('update host_vault set key_id = randomblob(16)').run();
    h.p.kill();
    await h.back();
    await h.until(() => indexOf(h)[0]?.state).toBe('present');
    await h.away();
    await h.load([said('It works again')]);
    expect(await fire(h, one.id, 1)).toMatchObject([{ run: 'completed' }]);
  });

  it('gives up a host that is gone, and lists what the person has to change', async () => {
    const h = await pair();
    await optIn(h);
    await give(h);
    await h.until(() => indexOf(h)[0]?.state).toBe('present');
    const { hosts } = h.t.client;
    const abandon = () => hosts.abandon({ id: h.p.id, confirm: true });
    await expect(abandon()).rejects.toMatchObject({ code: 'host.abandon_unneeded' });
    await h.away();
    const { value } = await abandon();
    expect(value).toMatchObject({ revoked: [], manual: [{ kind: 'provider' }] });
    const row = h.t.db.prepare(
      'select autonomy, abandoned_at, core_link_token_secret from hosts where id = ?',
    );
    expect(row.get(h.p.id)).toMatchObject({ autonomy: 'off', core_link_token_secret: null });
    expect(h.t.db.prepare('select count(*) from host_installs').pluck().get()).toBe(0);
    expect(await hosts.owed({})).toEqual([]);
  });
});
