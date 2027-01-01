import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { preparePolicyVault } from './m3-policy';
import { FREE, localWork } from './m8-work';
import { LEGS, type ContractBackend } from './transport';

/**
 * `reports.*` and the M8 part of `usage.*` (L21 §3, §5.9) on both legs: the same scripted calls,
 * the same sums, and the same error codes. The unknown and partial money of a priced provider is in
 * `m3-cloud-usage.contract.ts`.
 */
const UNKNOWN = {
  agentId: 'agt_01JM0CK00000000000000000ZZ',
  sessionId: 'ses_01JM0CK00000000000000000ZZ',
  providerId: 'prv_01JM0CK00000000000000000ZZ',
} as const;
const range = '7d' as const;

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`reports on the ${leg.name} Core (L21 §3)`, () => {
    let backend: ContractBackend | undefined;
    let work: Awaited<ReturnType<typeof localWork>>;
    const ran: { runId: string; sessionId: string }[] = [];
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };

    beforeAll(async () => {
      backend = await leg.factory(leg.name === 'mock' ? 'fresh' : 'team');
      work = await localWork(client(), 'Report bot');
      ran.push(await work.call('one'), await work.call('two'));
    }, 90_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('sums the same calls in totals, series, breakdowns and the agent stats', async () => {
      const agentId = work.agent.id;
      const report = await client().reports.usage({ range, agentId });
      const all = { requests: 2, tokens: 90, ...FREE };
      expect(report.totals).toMatchObject({ ...all, activeAgents: 1, cacheHitRate: 0 });
      // Nothing to compare with is unknown, never "up 100 %".
      expect(report.totals.trend).toEqual({
        tokens: null,
        billed: null,
        equivalent: null,
        requests: null,
      });
      expect(report.series).toHaveLength(7);
      expect(report.series.at(-1)).toMatchObject({ inputTokens: 80, outputTokens: 10 });
      expect(report.byProvider).toMatchObject([{ id: work.connection.id, local: true, ...all }]);
      expect(report.byModel).toMatchObject([{ id: work.model.id, ...all }]);
      expect(report.byAgent).toMatchObject([{ id: agentId, label: 'Report bot', ...all }]);
      expect(report.byProject).toMatchObject([{ id: 'none', ...all }]);
      expect(await client().usage.agentStats({ agentId })).toEqual({
        tokensThisWeek: 90,
        billedThisWeekUsd: 0,
        equivalentThisWeekUsd: 0,
        costPartial: false,
        tokensByDay: [0, 0, 0, 0, 0, 0, 90],
      });
      const series = await client().reports.series({ range, dimension: 'agent', id: agentId });
      expect(series.map((point) => point.requests)).toEqual([0, 0, 0, 0, 0, 0, 2]);
    });

    it('pages the sessions and gives the steps of one', async () => {
      const filter = { range, agentId: work.agent.id };
      const first = await client().reports.sessions({ ...filter, limit: 1 });
      expect(first.items).toMatchObject([
        { agentId: work.agent.id, status: 'completed', tokens: 45, billedUsd: 0 },
      ]);
      const next = await client().reports.sessions({
        ...filter,
        limit: 1,
        cursor: first.nextCursor ?? '',
      });
      expect(new Set([first.items[0]?.id, next.items[0]?.id])).toEqual(
        new Set(ran.map((run) => run.sessionId)),
      );
      expect((await client().reports.sessions({ ...filter, status: 'failed' })).items).toEqual([]);
      const id = first.items[0]?.id;
      if (!id) throw new Error('the report has no session');
      const { steps, overhead } = await client().reports.sessionSteps({ sessionId: id });
      expect(steps).toMatchObject([{ kind: 'reply', requests: 1, tokens: 45, failed: false }]);
      expect(overhead).toMatchObject({ requests: 0, tokens: 0, billedUsd: 0 });
    });

    it('prices one piece of work', async () => {
      const run = ran[0]!;
      expect(await client().usage.costOf({ rootRunId: run.runId })).toMatchObject({
        requests: 1,
        tokens: 45,
        ...FREE,
        truncated: false,
      });
    });

    it('keeps an alert rule for each connection', async () => {
      const providerId = work.connection.id;
      const { value } = await client().usage.setAlertRule({ providerId, threshold: 0.7 });
      expect(value.threshold).toBe(0.7);
      const off = await client().usage.setAlertRule({ providerId, enabled: false });
      expect(off.value).toEqual({ enabled: false, threshold: 0.7 });
      const row = (await client().reports.limits({})).find((r) => r.providerId === providerId);
      if (row) expect(row.rule).toEqual(off.value);
    });

    it('has the budget of the month, and none before one is set', async () => {
      if (leg.name === 'real')
        expect((await client().reports.usage({ range })).budget.monthlyLimitUsd).toBeNull();
      await preparePolicyVault(client());
      await client().guardrails.setBudget({ scope: 'workspace-month', limitMicroUsd: 25_000_000 });
      const { budget } = await client().reports.usage({ range });
      expect(budget.monthlyLimitUsd).toBe(25);
      if (leg.name === 'real') expect(budget.spent).toEqual({ billedUsd: 0, equivalentUsd: 0 });
      // The limit covers the workspace, so a filter does not change what counts against it.
      const filtered = await client().reports.usage({ range, agentId: work.agent.id });
      expect(filtered.budget).toEqual(budget);
    });

    it('exports one line for each call', async () => {
      const { value } = await client().reports.export({
        range,
        agentId: work.agent.id,
        format: 'csv',
      });
      expect(value).toMatchObject({ rows: 2, truncated: false });
      const blob = await client().blobs.read({
        blobId: value.blobId,
        offset: 0,
        length: 64 * 1024,
      });
      const lines = Buffer.from(blob.bytes, 'base64').toString('utf8').trim().split(/\r?\n/);
      expect(lines).toHaveLength(3);
      expect(lines[0]).toContain('billed_usd');
    });

    it('refuses an id that nobody knows, with the same code', async () => {
      const { reports, usage } = client();
      const { agentId, providerId, sessionId } = UNKNOWN;
      const invalid = { code: 'usage.invalid_filter' };
      await expect(reports.usage({ range, agentId })).rejects.toMatchObject(invalid);
      await expect(reports.sessions({ range, agentId })).rejects.toMatchObject(invalid);
      await expect(reports.export({ range, agentId, format: 'csv' })).rejects.toMatchObject(
        invalid,
      );
      await expect(
        reports.series({ range, dimension: 'agent', id: agentId }),
      ).rejects.toMatchObject(invalid);
      await expect(usage.agentStats({ agentId })).rejects.toMatchObject(invalid);
      await expect(usage.setAlertRule({ providerId, enabled: true })).rejects.toMatchObject(
        invalid,
      );
      await expect(reports.sessionSteps({ sessionId })).rejects.toMatchObject({
        code: 'usage.not_found',
      });
    });
  });
}
