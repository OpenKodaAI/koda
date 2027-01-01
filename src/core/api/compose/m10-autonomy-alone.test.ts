import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import {
  bundleOf,
  findIn,
  fire,
  firedBy,
  give,
  DAY,
  HOUR,
  indexOf,
  optIn,
  pass,
  policyOf,
  vaultOf,
  type Pair,
} from './m10-autonomy-fixture';
import { linked } from './m10-alone-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';

/** What stops a host that is alone (L24b §5.33.2, §5.33.3, §5.33.8). */

const TIME = { timeout: 30_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const keyFile = (h: Pair) => join(h.p.space, 'vault.key');
const ready = (h: Pair) => h.until(() => indexOf(h)[0]?.state).toBe('present');
const runsOf = (h: Pair, id: string) => firedBy(h, id).filter(({ run_id }) => run_id !== null);

describe.skipIf(process.platform === 'win32')('what stops a host that is alone', TIME, () => {
  it('L24b AC 59: fires nothing after the lease, and a run that waited then stays for the person', async () => {
    const h = await pair();
    await optIn(h, { maxOfflineDays: 1 });
    const one = await give(h, { cron: '45 1,23 * * *' });
    await ready(h);
    await h.away();
    await h.load([said('Quiet'), ...RUN_FIXTURES.writeNeedsApproval.turns]);
    const last = () => firedBy(h, one.id).at(-1)?.run;
    await fire(h, one.id, 1, 2 * HOUR);
    await pass(h, 21.8 * HOUR, HOUR / 4);
    await h.until(last).toBe('waiting_approval');
    // The day of the lease ends a few minutes later, and then the schedule comes again.
    await pass(h, 3 * HOUR, HOUR / 4);
    await h.until(last).toBe('paused');
    expect(runsOf(h, one.id)).toHaveLength(2);
    // What it was trusted with is still there: that has a time of its own.
    expect(vaultOf(h)).toHaveLength(1);
    await h.back();
    await linked(h, 60_000);
    expect(last()).toBe('paused');
    const runId = String(runsOf(h, one.id).at(-1)?.['run_id']);
    await h.until(() => h.run(runId)).toMatchObject({ status: 'paused' });
    await h.t.client.runs.resume({ runId });
    // Its question has expired in the meantime, so it stands where the person can answer it again.
    await h
      .until(() => firedBy(h, one.id).at(-1))
      .toMatchObject({ run: 'held', hold_reason: 'approval-expired' });
  });

  it('L24b AC 59: deletes what it was trusted with when no desktop comes, and gets it again from the next', async () => {
    const h = await pair();
    await optIn(h, { orphanDays: 1, maxOfflineDays: null });
    const one = await give(h, { cron: '0 */6 * * *' });
    await ready(h);
    await h.away();
    await h.load(Array.from({ length: 9 }, () => said('Quiet')));
    await fire(h, one.id, 3, 6 * HOUR);
    await pass(h, 12 * HOUR);
    expect(existsSync(keyFile(h))).toBe(false);
    expect(vaultOf(h)).toEqual([]);
    const known = runsOf(h, one.id).length;
    await pass(h, 24 * HOUR);
    expect(runsOf(h, one.id)).toHaveLength(known);
    // This is what it answers as `orphan_stopped`.
    const orphaned = h.host.prepare("select count(*) from autonomy_state where key = 'orphaned'");
    expect(orphaned.pluck().get()).toBe(1);

    await h.back();
    // The stop is the host's own, and no pause that a person asked for.
    const here = h.t.db.prepare('select enabled, paused_reason from automations where id = ?');
    expect(here.get(one.id)).toEqual({ enabled: 1, paused_reason: null });
    await ready(h);
    const told = h.t.db.prepare(
      "select count(*) from events where name = 'host.vault_orphan_deleted'",
    );
    expect(told.pluck().get()).toBe(1);
    expect(existsSync(keyFile(h))).toBe(true);
    expect(findIn(h.p.space, h.t.providerKey)).toEqual([]);
    // The entries came before the reconcile, which lets it fire again.
    await h.away();
    await pass(h, 6 * HOUR);
    await h.until(() => runsOf(h, one.id).length).toBeGreaterThan(known);
  });

  it('R5438: a clock that is wrong for a moment ends nothing for good, and one that is set back gives no time', async () => {
    const h = await pair();
    await optIn(h, { orphanDays: 2, maxOfflineDays: 2 });
    const one = await give(h, { cron: '0 */6 * * *' });
    await ready(h);
    await h.away();
    await h.load(Array.from({ length: 9 }, () => said('Quiet')));
    const { clock } = h.p.host;
    const right = clock.now();
    clock.setWall(right + 90 * DAY);
    await pass(h, 5 * 60_000);
    clock.setWall(right + 5 * 60_000);
    await pass(h, HOUR);
    expect(existsSync(keyFile(h))).toBe(true);
    await fire(h, one.id, 1, 6 * HOUR);

    // Every day it is set back to the first one.
    for (let day = 0; day < 3; day += 1) {
      await pass(h, 20 * HOUR);
      clock.setWall(clock.now() - 19 * HOUR);
    }
    await pass(h, DAY);
    expect(existsSync(keyFile(h))).toBe(false);
  });

  it('fires nothing while it is stopped, and nothing for an agent that no policy names', async () => {
    const h = await pair();
    const bundle = await bundleOf(h);
    await optIn(h);
    const one = await give(h);
    await ready(h);
    const { call } = h.p.cores().current(h.p.id)!;
    const policy = policyOf(bundle, h.t.clock.now() + 1);
    const told = {
      ...{ enabled: true, orphanAfterMs: null, envelope: { agentDay: {}, workspaceMonth: 0 } },
    };
    await call.hostlink.autonomy.set({ ...told, policy: { ...policy, agents: [] } });
    // An older one that names the agent again does not bring it back.
    await call.hostlink.autonomy.set({ ...told, policy: { ...policy, at: policy.at - 1 } });
    await h.away();
    await pass(h, 2 * HOUR);
    expect(runsOf(h, one.id)).toEqual([]);

    await h.t.client.guardrails.engageKillSwitch({});
    await h.back();
    await h.away();
    await pass(h, 2 * HOUR);
    expect(runsOf(h, one.id)).toEqual([]);
  });

  it('L24b AC 57, L03 AC 31: a run gets the entries of its own automation, also when a row was changed', async () => {
    const h = await pair();
    const second = await h.cloud('Another account');
    const form = tableForm(second.connectionId, { modelId: second.modelId, name: 'Una' });
    const agent = (await h.t.client.agents.create({ form })).value;
    await optIn(h);
    const mine = await give(h);
    const other = await give(h, { agentId: agent.id });
    await h.until(() => vaultOf(h).length).toBe(2);
    await h.away();
    // Somebody with the database lets the key of the other one serve the first one too.
    h.host.prepare('update host_vault set scope_json = ?').run(JSON.stringify([mine.id]));
    await h.load([said('For the first'), said('Again')]);
    await pass(h, HOUR);
    await h.until(() => firedBy(h, mine.id)[0]?.run).toBe('completed');
    await h
      .until(() => firedBy(h, other.id)[0])
      .toMatchObject({
        ...{ run: 'held', hold_reason: 'credentials' },
      });
    // Somebody with the database gives the row another name. It does not open under that.
    h.host.prepare("update host_vault set ref = ref || 'x'").run();
    await pass(h, HOUR);
    await h.until(() => firedBy(h, mine.id)[1]?.hold_reason).toBe('credentials');
    expect(findIn(h.p.space, h.t.providerKey)).toEqual([]);
  });
});
