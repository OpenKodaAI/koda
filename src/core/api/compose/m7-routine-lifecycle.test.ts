import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, type Desktop } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { MINUTE } from './m7-events-fixture';
import { issue, watching } from './m7-linear-fixture';
import { hourly, routineDesktop, type RoutineDesk } from './m7-routine-fixture';

/** What happens to routines and automations when their agent is paused, archived, copied or deleted. */

const desktop = routineDesktop(() => startFakeProviderServer([...defaultRoutes]));
const agt = (id: string) => id as `agt_${string}`;
const DAY = 86_400_000;

const definition = (agentId: string, name: string) => ({
  name,
  agentId: agt(agentId),
  prompt: `Do the work of ${name}`,
  trigger: hourly,
});
const routine = async (d: RoutineDesk, agentId: string, name: string) =>
  (await d.t.client.routines.create(definition(agentId, name))).value.id;
const automation = async (d: RoutineDesk, agentId: string, name: string) =>
  (await d.t.client.automations.create(definition(agentId, name))).value.id;
const states = (d: RoutineDesk) =>
  Object.fromEntries(d.routines().map((row) => [row.id, row.enabled ? 'on' : row.paused_reason]));

it('L10 AC 7: a paused agent starts nothing, and its next run waits until it is resumed', async () => {
  const d = await desktop();
  const { client } = d.t;
  const rune = await d.agent('Rune');
  const id = await routine(d, rune, 'Rounds');
  await client.agents.pause({ id: agt(rune) });
  const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agt(rune)] });
  const { runId } = await d.send(dm.id, 'Are you there?');
  await d.until(() => d.run(runId ?? '').status === 'held');
  expect(d.run(runId ?? '')).toMatchObject({ hold_reason: 'agent-paused' });

  const before = d.all().length;
  for (let i = 0; i < 3; i += 1) d.nextHour();
  await d.until(() => d.occurrences(id).length === 3);
  expect(d.occurrences(id)).toMatchObject(
    Array.from({ length: 3 }, () => ({
      status: 'skipped',
      skip_reason: 'agent-paused',
      run_id: null,
    })),
  );
  expect(d.all()).toHaveLength(before);

  await d.t.load([done]);
  await client.agents.resume({ id: agt(rune) });
  await d.ended(runId ?? '');
  expect(d.run(runId ?? '').status).toBe('completed');
  // The three that it missed stay missed.
  expect(d.occurrences(id)).toHaveLength(3);
});

it('L10 AC 8, L18 AC 31: archiving pauses what was on, and unarchiving turns exactly that on again', async () => {
  const d = await desktop();
  const { client } = d.t;
  // The first one leads the workspace and can neither be archived nor deleted.
  const other = await d.agent('Vesna');
  const rune = await d.agent('Rune');
  const [on, off] = [await routine(d, rune, 'Rounds'), await routine(d, rune, 'Watch')];
  const [target, failing] = [
    await automation(d, rune, 'Digest'),
    await automation(d, rune, 'Sync'),
  ];
  const elsewhere = await automation(d, other, 'Elsewhere');
  await client.automations.setEnabled({ id: off, enabled: false });
  d.t.db
    .prepare(
      "update automations set enabled = 0, paused_reason = 'failures', next_run_at = null where id = ?",
    )
    .run(failing);

  await d.t.load([{ ...turn([{ text: 'Late' }]), delayMs: DAY }]);
  const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agt(rune)] });
  const { runId } = await d.send(dm.id, 'Count the boats');
  await d.running(runId ?? '');
  await expect(client.agents.archive({ id: agt(rune) })).rejects.toMatchObject({
    code: 'agent.busy',
  });
  expect(states(d)[on]).toBe('on');
  await client.agents.archive({ id: agt(rune), cancelRuns: true });
  await d.ended(runId ?? '');
  expect(d.run(runId ?? '').status).toBe('cancelled');
  await d.until(() => states(d)[on] !== 'on');
  expect(states(d)).toEqual({
    [on]: 'agent-archived',
    [off]: 'user',
    [target]: 'agent-archived',
    [failing]: 'failures',
    [elsewhere]: 'on',
  });
  await expect(d.send(dm.id, 'Still there?')).rejects.toMatchObject({ code: 'agent.archived' });
  for (const id of [on, off, target])
    await expect(client.automations.setEnabled({ id, enabled: true })).rejects.toMatchObject({
      code: 'agent.archived',
    });

  // The Core stops right after the event of the unarchive was stored.
  d.t.clock.advance(3 * DAY);
  await client.agents.unarchive({ id: agt(rune) });
  await d.t.restart(true);
  await d.until(() => states(d)[on] === 'on');
  expect(states(d)).toEqual({
    [on]: 'on',
    [off]: 'user',
    [target]: 'on',
    [failing]: 'failures',
    [elsewhere]: 'on',
  });
  expect([...d.occurrences(on), ...d.occurrences(target)]).toEqual([]);
});

it('L18 AC 23: deleting an agent deletes its routines and pauses its automations', async () => {
  const d = await desktop();
  await d.agent('Vesna');
  const rune = await d.agent('Rune');
  await routine(d, rune, 'Rounds');
  await d.acts(rune, 'Plan it', [
    ['routine_create', { name: 'Own', instruction: 'Look around', trigger: hourly }],
  ]);
  const kept = await automation(d, rune, 'Digest');
  await d.t.client.agents.delete({ id: agt(rune), confirmName: 'Rune' });
  await d.until(() => d.routines().length === 1);
  await d.until(() => states(d)[kept] !== 'on');
  expect(states(d)).toEqual({ [kept]: 'agent-missing' });
  d.nextHour();
  expect(d.occurrences(kept)).toEqual([]);
});

it('L10 AC 6: a duplicate has the routines, off, and still knows who wrote them', async () => {
  const d = await desktop();
  const { client } = d.t;
  const rune = await d.agent('Rune');
  await routine(d, rune, 'Rounds');
  await d.acts(
    rune,
    'Plan it',
    [
      ['routine_create', { name: 'Own', instruction: 'Look around', trigger: hourly }],
      ['routine_create', { name: 'Hook', instruction: 'Listen', trigger: { kind: 'webhook' } }],
    ],
    { depth: 1 },
  );
  const { value: copy } = await client.agents.duplicate({ id: agt(rune) });
  expect(copy.counts.routines).toBe(3);
  expect((await client.agents.get({ id: agt(rune) })).counts.routines).toBe(3);
  const copies = d.routines().filter((row) => row.agent_id === copy.id);
  expect(copies).toMatchObject([
    { name: 'Rounds', enabled: 0, author_kind: 'user', next_run_at: null },
    { name: 'Own', enabled: 0, author_kind: 'agent', chain_depth: 2, origin_mode_cap: 'auto-edit' },
    { name: 'Hook', enabled: 0, author_kind: 'agent', webhook_token: null },
  ]);
  await expect(
    client.automations.setEnabled({ id: copies[2]?.id as `rtn_${string}`, enabled: true }),
  ).rejects.toMatchObject({ code: 'automation.needs_confirmation' });
});

it('L10 AC 19, 20: a package carries the routines, and an import adopts them at once and off', async () => {
  const d = await desktop();
  const { client } = d.t;
  const rune = await d.agent('Rune');
  await routine(d, rune, 'Rounds');
  d.t.dialogs.save = join(d.t.home, 'rune.koda-agent');
  d.t.dialogs.confirmed = true;
  const { value: file } = await client.agents.export({
    id: agt(rune),
    include: { memory: false, knowledgeFiles: false },
  });
  const { value: review } = await client.agents.importStage({
    grant: (await d.t.grant(file.path, 'directory')) as never,
  });
  const { value: imported } = await client.agents.importCommit({
    importId: review.importId,
    name: 'Rune two',
    acceptSkills: [],
    trustScripts: [],
    acceptMemory: 'none',
    pinMemory: [],
  });
  const [adopted] = d.routines().filter((row) => row.agent_id === imported.id);
  expect(adopted).toMatchObject({
    name: 'Rounds',
    prompt: 'Do the work of Rounds',
    cron: '0 * * * *',
    enabled: 0,
    paused_reason: 'import',
  });
  expect(imported.counts.routines).toBe(1);
  const id = adopted?.id as `rtn_${string}`;
  await expect(d.phone().automations.setEnabled({ id, enabled: true })).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  await client.automations.setEnabled({ id, enabled: true });
  expect(states(d)[id]).toBe('on');
});

/** A backup now, three days in which only `id` is off, and the backup again. */
async function restored(t: Desktop, id: string) {
  const { storage } = t.client;
  const { value } = await storage.backup({});
  await t.waitForJob(value.jobId);
  const manual = (await storage.listBackups({})).items.find(({ kind }) => kind === 'manual');
  if (!manual) throw new Error('no backup');
  await t.client.automations.setEnabled({ id: id as `rtn_${string}`, enabled: false });
  t.clock.advance(3 * DAY);
  t.dialogs.confirmed = true;
  await storage.restore({ backupId: manual.id, confirm: 'restore' });
  await t.restart(true);
}

it('L18 AC 37: a restored backup catches up on nothing', { timeout: 60_000 }, async () => {
  const d = await desktop();
  const rune = await d.agent('Rune');
  const id = await routine(d, rune, 'Rounds');
  await d.t.client.routines.update({
    id,
    patch: { trigger: { ...hourly, missed: 'catch-up', catchUpMax: 5 } },
  });
  await d.t.load([done]);
  d.nextHour();
  expect(await d.ran(id)).toMatchObject({ status: 'success' });
  await restored(d.t, id);
  expect(states(d)[id]).toBe('on');
  await d.until(() => d.routine(id).next_run_at !== null);
  expect(d.occurrences(id)).toHaveLength(1);
  // Its model waits for the credential that a restore asks for again, so only the start is checked.
  d.nextHour();
  await d.until(() => d.occurrences(id).length > 1);
  expect(d.occurrences(id)).toHaveLength(2);
  expect(d.occurrences(id)[1]).toMatchObject({ cause: 'schedule', missed_count: null });
});

it(
  'L18 AC 37: the first poll of an event after a restore fires nothing',
  { timeout: 60_000 },
  async () => {
    const x = await watching(desktopFixture(() => startFakeProviderServer([...defaultRoutes])));
    await restored(x.t, x.id);
    expect(x.t.db.prepare('select * from event_polls').all()).toEqual([]);
    // A restore asks for every sign-in again. Meanwhile the issue has changed.
    await x.connect(x.accountId);
    await x.addCredential();
    await x.t.client.automations.setEnabled({ id: x.id, enabled: true });
    x.linear.state.issues = [issue(x.at, 'Done', 60, 'h1')];
    await x.pass(5 * MINUTE);
    expect(x.received()).toEqual([]);
    expect(x.runs()).toEqual([]);
    // The positions move on from there.
    expect(x.t.db.prepare('select count(*) from event_polls').pluck().get()).toBe(1);
  },
);
