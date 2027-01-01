import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { calls, homeOf, teamOf, workersOf, type Pair } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** A worker of another agent works with what that agent has, not with what its caller has (R5101). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

type Agents = Pair['t']['client']['agents'];
async function change(
  h: Pair,
  id: `agt_${string}`,
  patch: Parameters<Agents['update']>[0]['patch'],
) {
  const { rev } = await h.t.client.agents.get({ id });
  await h.t.client.agents.update({ id, rev, patch });
}
/** Two agents in one session of a host, each with a model and an account of its own. */
async function two(h: Pair) {
  const other = await h.cloud('Second');
  const { target, team } = await teamOf(h, true);
  await change(h, target, {
    ...{ providerId: other.connectionId, modelId: other.modelId },
  });
  return { other, target, team };
}
const accounts = (h: Pair) =>
  homeOf(h).onHost<{ agent: string; model: string }>(
    `select r.agent_id as agent, u.model_id as model from usage_events u
       join runs r on r.id = u.run_id order by u.rowid`,
  );

describe.skipIf(process.platform === 'win32')('two agents on a host', { timeout: 60_000 }, () => {
  it('L04 §5.9: a worker falls back to the second model of its own agent', async () => {
    const h = await pair({ writes: true });
    const { other, target, team } = await two(h);
    // The other one of the two is the second model of each agent.
    for (const [agentId, modelId] of [
      [h.agentId, other.modelId],
      [target, h.modelId],
    ] as const)
      await change(h, agentId, { fallbackModelId: modelId, fallbackAllowCrossing: true });
    await h.load([
      calls(['delegate', { instruction: 'Look.', agent_id: target, wait: true }]),
      said('It is green'),
      said('Thanks'),
    ]);
    await h.load([{ error: { kind: 'rate_limit', retryAfterS: 3_600 } }], other.connectionId);
    const { runId } = await homeOf(h).starts('Work', team);
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    // The end of a worker may come here after the end of its caller.
    await h
      .until(() => workersOf(h).here())
      .toMatchObject([{ agent_id: target, state: 'finished' }]);
    expect(accounts(h)).toContainEqual({ agent: target, model: h.modelId });
  });

  it('L24b §5.10: the helper of a worker works with the key of that worker', async () => {
    const h = await pair({ writes: true });
    const { other, target, team } = await two(h);
    await h.load([
      calls(['delegate', { instruction: 'Look.', agent_id: target, wait: true }]),
      said('Thanks'),
    ]);
    await h.load(
      [
        calls(['delegate', { instruction: 'Look closer.', wait: true }]),
        said('Green'),
        said('It is green'),
      ],
      other.connectionId,
    );
    const { runId } = await homeOf(h).starts('Work', team);
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(accounts(h).filter(({ model }) => model === other.modelId)).toHaveLength(3);
  });

  it('L24b §5.18: "Always allow" for one agent is not an answer for the other one', async () => {
    const h = await pair();
    const { target, team } = await teamOf(h);
    const { approvals } = h.t.client;
    const touch = calls(['shell', { command: 'touch made' }]);
    await h.load([
      touch,
      touch,
      calls(['delegate', { instruction: 'Make it too.', agent_id: target, wait: true }]),
      touch,
      said('Made'),
      said('Thanks'),
    ]);
    const { runId } = await homeOf(h).starts('Work', team);
    const waiting = async () => (await approvals.list({ state: 'pending' })).items;
    await h.until(async () => (await waiting()).map(({ agentId }) => agentId)).toEqual([h.agentId]);
    const [own] = await waiting();
    expect(own).toMatchObject({ alwaysOffered: true, toolName: 'shell' });
    await approvals.answer({ approvalId: own!.id, answer: 'always-allow' });

    await h.until(async () => (await waiting()).map(({ agentId }) => agentId)).toEqual([target]);
    const [other] = await waiting();
    expect(other).toMatchObject({ toolName: 'shell' });
    await approvals.answer({ approvalId: other!.id, answer: 'allow-once' });
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
  });
});
