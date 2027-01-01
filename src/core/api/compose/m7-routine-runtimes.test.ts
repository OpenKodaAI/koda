import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { codexPeer } from '../../../../test/fixtures/m6-codex-peer';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { Desktop } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { claudeDesktop, connectClaude } from './m6-cli-fixture';
import { connectSubscription } from './m6-codex-client-fixture';
import { channelDesktop } from './m7-channels-fixture';
import { hookAddress } from './m7-events-fixture';
import { hourly, routineDesk, routineDesktop, type RoutineDesk } from './m7-routine-fixture';

/** Automations of agents that work on a subscription, and what their runs cost. */

const server = () => startFakeProviderServer([...defaultRoutes]);
const agt = (id: string) => id as `agt_${string}`;

/** The rights each thread of the Codex peer was opened with. */
const policies = (t: Desktop) =>
  readFileSync(join(t.home, 'trace'), 'utf8')
    .split('\n')
    .flatMap((line) => (line.startsWith('policy ') ? [line.slice('policy '.length)] : []));

it.skipIf(process.platform === 'win32')(
  'L05 AC 26: Codex opens a webhook run, and a chat that became tainted, without its own rights',
  { timeout: 60_000 },
  async () => {
    const d = await routineDesk(() =>
      channelDesktop(async () => (await connectSubscription('codex', server)).app),
    );
    const { t } = d;
    // It writes down what it is asked for, and accepts it.
    writeFileSync(
      join(t.home, 'peer.cjs'),
      codexPeer
        .replace("params.approvalPolicy!=='untrusted'", "mark('policy '+params.approvalPolicy)")
        .replace(
          "existsSync(file('change-approval'))?'never':'untrusted'",
          'params.approvalPolicy',
        ),
    );
    const [agent] = d.rows<{ id: string; rev: number }>('select id, rev from agents');
    const id = agt(agent?.id ?? '');
    await t.client.agents.update({
      id,
      rev: agent?.rev ?? 0,
      patch: { permissions: { mode: 'auto-edit' } },
    });
    const { value: dm } = await t.client.conversations.create({ kind: 'dm', agentIds: [id] });
    await t.client.sessions.clear({ conversationId: dm.id });
    await t.waitForRun((await d.send(dm.id, 'Look around')).runId ?? '');
    expect(policies(t)).toEqual(['on-request']);

    const port = await hookAddress(t);
    const { value: hook } = await t.client.routines.create({
      name: 'Hook',
      agentId: id,
      prompt: 'Look at it',
      trigger: { kind: 'webhook' },
    });
    t.dialogs.confirmed = true;
    const { value } = await t.client.automations.revealWebhookSecret({ id: hook.id });
    const token = d.routine(hook.id).webhook_token ?? '';
    expect(await d.deliver(port, token, value.secret, '{"n":1}', 'd1')).toBe(202);
    const row = await d.ran(hook.id);
    expect(row).toMatchObject({ status: 'success', tainted: 1 });
    expect(d.run(row.run_id ?? '')).toMatchObject({ unattended: 1 });
    expect(policies(t)).toEqual(['on-request', 'untrusted']);

    // Its result came into the chat with the person, whose next turn is held to the same.
    await t.waitForRun((await d.send(dm.id, 'And now?')).runId ?? '');
    expect(policies(t)).toEqual(['on-request', 'untrusted', 'untrusted']);
  },
);

/** What the screens say about the run, next to the rows of the ledger. */
async function costs(d: RoutineDesk, id: string, index = 0) {
  const row = await d.ran(id, index);
  const { items } = await d.t.client.automations.runs({ id: id as `rtn_${string}` });
  const shown = items.find((run) => run.id === row.id);
  const [ledger] = d.rows<{ tokens: number; billed: number; equivalent: number }>(
    `select sum(input_tokens + output_tokens) as tokens, sum(billed_micro) as billed,
       sum(equivalent_micro) as equivalent from usage_events where run_id = ?`,
    row.run_id,
  );
  return { shown, ledger };
}
const routineOf = async (d: RoutineDesk, agentId: string) =>
  (
    await d.t.client.routines.create({
      name: 'Rounds',
      agentId: agt(agentId),
      prompt: 'Do the rounds',
      trigger: hourly,
    })
  ).value.id;

it('L18 AC 22: the numbers of a run are those of the ledger', async () => {
  const d = await routineDesktop(server)();
  const id = await routineOf(d, await d.agent('Rune'));
  await d.t.load([{ ...done, usage: { input: 120, output: 30 } }]);
  await d.t.client.automations.runNow({ id });
  const { shown, ledger } = await costs(d, id);
  expect(ledger?.tokens).toBe(150);
  expect(shown).toMatchObject({ tokens: 150, billedUsd: (ledger?.billed ?? NaN) / 1_000_000 });
});

it.skipIf(process.platform === 'win32')(
  'L18 AC 22: a run on a subscription bills nothing and says what it would have cost',
  { timeout: 60_000 },
  async () => {
    let agentId = '';
    const d = await routineDesk(() =>
      channelDesktop(async () => {
        const { app, target } = await connectClaude(await claudeDesktop(server)());
        agentId = target.agentId;
        return app;
      }),
    );
    const id = await routineOf(d, agentId);
    await d.t.client.automations.runNow({ id });
    const { shown, ledger } = await costs(d, id);
    expect(ledger).toEqual({ tokens: 14, billed: 0, equivalent: 10_000 });
    expect(shown).toMatchObject({ tokens: 14, billedUsd: 0, equivalentUsd: 0.01 });
    // The two are never added up for the person.
    expect(
      Object.keys(shown ?? {})
        .filter((key) => /usd|cost/i.test(key))
        .sort(),
    ).toEqual(['billedUsd', 'equivalentUsd']);
  },
);
