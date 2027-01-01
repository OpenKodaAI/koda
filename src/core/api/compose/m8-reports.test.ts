import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { openChatTest } from '../testing';

/** `reports.*` over a composed Core: a real run, its ledger rows and the client that reads them. */

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

const HOUR = 3_600_000;
const turn = {
  stream: [{ text: 'All done.' }],
  usage: { input: 20, output: 3 },
  finish: 'stop',
};

async function finishedRun() {
  const h = await openChatTest(server.url, [turn], onTestFinished);
  const runId = await h.send();
  await expect.poll(() => h.row(runId)).toMatchObject({ status: 'completed' });
  const { session_id: sessionId } = h.row(runId) as { session_id: string };
  return { ...h, runId, sessionId };
}

it('answers a run with its provider, agent, session, steps and cost', async () => {
  const { client, runId, sessionId, agent, primary } = await finishedRun();
  const report = await client.reports.usage({ range: '7d', agentId: agent.id });
  expect(report.totals).toMatchObject({ tokens: 23, requests: 1, billedUsd: 0 });
  expect(report.byProvider).toMatchObject([
    { id: primary.providerId, label: 'Fake Ollama', brand: 'ollama', local: true },
  ]);
  expect(report.byAgent).toMatchObject([{ id: agent.id, label: agent.name }]);
  expect(report.byModel).toMatchObject([{ id: primary.modelId, tokens: 23 }]);
  expect(report.sessions).toMatchObject([
    { id: sessionId, status: 'completed', agentId: agent.id },
  ]);
  const { items, nextCursor } = await client.reports.sessions({ range: '24h' });
  expect(items).toEqual(report.sessions);
  expect(nextCursor).toBeNull();
  const { steps, overhead } = await client.reports.sessionSteps({ sessionId });
  expect(steps).toMatchObject([{ kind: 'reply', tokens: 23, failed: false }]);
  expect(steps.reduce((n, step) => n + step.tokens, overhead.tokens)).toBe(items[0]?.tokens);
  const series = await client.reports.series({
    range: '24h',
    dimension: 'provider',
    id: primary.providerId,
  });
  expect(series.reduce((n, point) => n + point.requests, 0)).toBe(1);
  expect(await client.usage.agentStats({ agentId: agent.id })).toMatchObject({
    tokensThisWeek: 23,
    costPartial: false,
  });
  // What the person wrote is no message of the agent (L10 §5.6.3).
  expect((await client.agents.get({ id: agent.id })).stats).toEqual({ messages: 1, tasksDone: 0 });
  expect(await client.usage.costOf({ rootRunId: runId })).toMatchObject({
    tokens: 23,
    truncated: false,
  });
  await expect(
    client.reports.usage({ range: '7d', agentId: 'agt_01JT0000000000000000000AB9' }),
  ).rejects.toMatchObject({ code: 'usage.invalid_filter' });
});

it('stores the export for the window that asked, and forgets it after an hour', async () => {
  const { client, clock, db } = await finishedRun();
  const stored = () =>
    db
      .prepare("select blob_id from blob_refs where owner_id glob 'usage-report:*' order by rowid")
      .pluck()
      .all();
  const { value } = await client.reports.export({ range: '7d', format: 'csv' });
  expect(value).toMatchObject({ rows: 1, truncated: false });
  const file = await client.blobs.read({ blobId: value.blobId, offset: 0, length: 65_536 });
  const [head, line] = Buffer.from(file.bytes, 'base64').toString().split('\r\n');
  expect(file.mime).toBe('text/csv');
  expect(head).toContain('billed_usd,equivalent_usd');
  expect(line).toContain('Fake Ollama');
  clock.advance(HOUR);
  const next = await client.reports.export({ range: '24h', format: 'csv' });
  expect(stored()).toEqual([next.value.blobId]);
});

it('keeps one alert rule for each connection and shows it with its limits', async () => {
  const { client, primary } = await finishedRun();
  const { providerId } = primary;
  const { value } = await client.usage.setAlertRule({ providerId, threshold: 0.9 });
  expect(value).toEqual({ enabled: true, threshold: 0.9 });
  const limits = await client.reports.limits({});
  // A local connection reports no window, so there is nothing to show.
  expect(limits.filter((one) => one.windows.length > 0)).toEqual([]);
  await expect(
    client.usage.setAlertRule({ providerId: 'prv_01JT0000000000000000000PB9', enabled: true }),
  ).rejects.toMatchObject({ code: 'usage.invalid_filter' });
});
