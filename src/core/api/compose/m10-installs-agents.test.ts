import { describe, expect, it } from 'vitest';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  type Pair,
  firedBy,
  give,
  HOUR,
  installRow,
  optIn,
  runsHere,
  together,
} from './m10-autonomy-fixture';
import { mirrorPair } from './m10-mirror-fixture';

/** An agent whose automation is on a host (L10 §4.1, §5.4, L24b §4.8 rule 1). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

async function withAgent(h: Pair) {
  await optIn(h);
  const form = tableForm(h.connectionId, { modelId: h.modelId, name: 'Nightly' });
  const { value: agent } = await h.t.client.agents.create({ form });
  const { id } = await give(h, { agentId: agent.id });
  await together(h, HOUR);
  await h.until(() => firedBy(h, id).length).toBe(1);
  return { id, agentId: agent.id };
}

const wanted = (h: Pair, id: string) => {
  const { desired, desired_reason: reason } = installRow(h, id) ?? {};
  return [desired, reason];
};
/** The host has applied what is wanted, and nothing is left to tell. */
const settled = (h: Pair, id: string) =>
  h.until(() => installRow(h, id)).toMatchObject({ state: 'installed', owed_at: null });

describe.skipIf(process.platform === 'win32')('an agent with an automation on a host', TIME, () => {
  it('L10 AC 29: a pause or an archive while the host is away stops it there, and both come back', async () => {
    const h = await pair();
    const { id, agentId } = await withAgent(h);
    const { agents } = h.t.client;
    for (const [stop, go, reason] of [
      [agents.pause, agents.resume, 'agent_paused'],
      [agents.archive, agents.unarchive, 'agent_archived'],
    ] as const) {
      const before = firedBy(h, id).length;
      // A run that this computer takes for an open one would keep the agent busy.
      const over = Array.from({ length: before }, () => 'success');
      await h.until(() => runsHere(h, id).map(({ status }) => status)).toEqual(over);
      await h.away();
      await stop({ id: agentId } as never);
      expect(wanted(h, id)).toEqual(['paused', reason]);
      await h.back();
      await settled(h, id);
      await together(h, 2 * HOUR);
      expect(firedBy(h, id)).toHaveLength(before);

      await go({ id: agentId });
      expect(wanted(h, id)).toEqual(['installed', null]);
      await settled(h, id);
      await together(h, HOUR);
      await h.until(() => firedBy(h, id).length).toBeGreaterThan(before);
    }
  });

  it('L10 AC 29: with the agent the install goes too', async () => {
    const h = await pair();
    const { id, agentId } = await withAgent(h);
    await h.away();
    await h.t.client.agents.delete({ id: agentId, confirmName: 'Nightly' });
    await h.until(() => wanted(h, id)).toEqual(['removed', 'agent_deleted']);
    await h.back();
    await h.until(() => installRow(h, id)).toBeUndefined();
    const before = firedBy(h, id).length;
    await together(h, 2 * HOUR);
    expect(firedBy(h, id).length).toBeLessThanOrEqual(before);
    // It is this computer's again, where nobody can do its work.
    expect(
      h.t.db.prepare('select enabled, paused_reason from automations where id = ?').get(id),
    ).toEqual({ enabled: 0, paused_reason: 'agent-missing' });
  });
});
