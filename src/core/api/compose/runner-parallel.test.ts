import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import type { FakeRoute } from '../../../../test/fake-provider-http';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { searchFrames } from '../../../../test/fixtures/anthropic-search';
import type { RequestBody } from './runner-search-fixture';
import { searchFixture } from './runner-search-fixture';

/** Two agents that ask their models at the same time, on one budget (L09 §5.13, R5755). */

const { slug, reply } = searchFrames;
/** One answer of 16,000 tokens at $75 for a million, and an answer of the vendor of two tokens. */
const MOST = 1_200_000;

async function twoAgents(signal: AbortSignal, limitMicroUsd: number) {
  /** The answers that the vendor still owes, in the order of the requests. */
  const owed: { run: number; answer(): void }[] = [];
  const route: FakeRoute = ({ method, path, body }) => {
    if (method !== 'POST' || path !== '/v1/messages') return undefined;
    const request = JSON.parse(body) as RequestBody;
    if (!request.stream) return undefined;
    const after = new Promise<void>((answer) =>
      owed.push({ run: body.includes('Hello one') ? 0 : 1, answer }),
    );
    return { ...reply([], 0), after };
  };
  const h = await searchFixture(signal, true, route);
  const { client } = h;
  await client.providers.setPriceOverride({
    catalogueKey: `anthropic/${slug}`,
    rule: { currency: 'USD', base: { input: 0, output: 75_000_000 } },
  });
  const form = { ...tableForm(h.providerConnectionId, { modelId: h.modelId }), name: 'Second' };
  const second = (await client.agents.create({ form })).value;
  const other = (await client.conversations.create({ kind: 'dm', agentIds: [second.id] })).value;
  await client.guardrails.setBudget({ scope: 'workspace-month', limitMicroUsd });
  const runs: string[] = [];
  for (const [{ id: conversationId }, text] of [
    [h.dm, 'Hello one'],
    [other, 'Hello two'],
  ] as const) {
    const input = { conversationId, text, uploadIds: [], delivery: 'queue' as const };
    runs.push((await client.sessions.send(input)).value.runId);
  }
  h.clock.advance(0);
  const status = h.db.prepare('select status from runs where id = ?').pluck();
  const states = () => runs.map((id) => status.get(id));
  const month = async () =>
    (await client.guardrails.budgets({})).find(({ scope }) => scope === 'workspace-month');
  return { h, runs, owed, states, month };
}

it('L09 §5.13: two runs at once stay within the month, and the second waits without a word', async ({
  signal,
}) => {
  const { h, owed, states, month } = await twoAgents(signal, MOST * 1.5);
  await expect.poll(() => owed.length).toBe(1);
  await sleep(150);
  // Both calls would cost up to $2.40 of $1.80. The second is not made, not held and not asked for.
  expect(owed).toHaveLength(1);
  expect(states()).toEqual(['running', 'running']);
  expect(await month()).toMatchObject({ spentMicroUsd: 0, state: 'ok' });
  expect(h.db.prepare('select count(*) from approvals').pluck().get()).toBe(0);
  owed[0]?.answer();
  await expect.poll(() => owed.length).toBe(2);
  const spent = (await month())?.spentMicroUsd ?? 0;
  expect(spent).toBeGreaterThan(0);
  expect(spent).toBeLessThan(1_000);
  owed[1]?.answer();
  await expect.poll(states).toEqual(['completed', 'completed']);
  expect(await month()).toMatchObject({ spentMicroUsd: spent * 2, state: 'ok' });
});

it('L09 §5.13: with room for both, both are on their way at once', async ({ signal }) => {
  const { owed, states } = await twoAgents(signal, MOST * 3);
  await expect.poll(() => owed.length).toBe(2);
  for (const { answer } of owed) answer();
  await expect.poll(states).toEqual(['completed', 'completed']);
});

it('L09 §5.13: a stop ends a run that waits for the other', async ({ signal }) => {
  const { h, runs, owed, states } = await twoAgents(signal, MOST * 1.5);
  await expect.poll(() => owed.length).toBe(1);
  await expect.poll(states).toEqual(['running', 'running']);
  const first = owed[0]?.run ?? 0;
  const waiting = 1 - first;
  await h.client.runs.stop({ runId: runs[waiting] as `run_${string}` });
  await expect.poll(() => states()[waiting]).toBe('cancelled');
  owed[0]?.answer();
  await expect.poll(() => states()[first]).toBe('completed');
  expect(owed).toHaveLength(1);
});
