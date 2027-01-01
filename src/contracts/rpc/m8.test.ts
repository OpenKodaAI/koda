import { isContractProcedure } from '@orpc/contract';
import { describe, expect, it } from 'vitest';
import { M7_IDS as ids } from '../entities/m7-entities.fixtures';
import { AutomationRunSchema } from '../entities/automation-runs';
import {
  AgentUsageStatsSchema,
  SessionUsageRowSchema,
  UsagePointSchema,
  UsageReportSchema,
} from '../entities/reports';
import { TodayUsageSchema } from '../entities/usage';
import { M8_ERROR_CATALOGUE } from '../errors-m8';
import { M8_EVENT_CATALOGUE } from '../events-m8';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import { reportMeta } from '../report-meta';
import { contract } from './index';

const all: Record<string, ProcedureMeta> = reportMeta;
const connection = 'prv_01JF0000000000000000000000';
const credential = 'crd_01JF0000000000000000000000';

function schemas(path: string) {
  let node: unknown = contract;
  for (const key of path.split('.')) node = (node as Record<string, unknown>)[key];
  if (!isContractProcedure(node)) throw new TypeError(`${path} is not a procedure`);
  const { inputSchema, outputSchema } = node['~orpc'];
  if (!inputSchema || !outputSchema) throw new TypeError(`${path} has no schemas`);
  return { input: inputSchema['~standard'], output: outputSchema['~standard'] };
}
const accepts = async (path: string, value: unknown) =>
  !(await schemas(path).input.validate(value)).issues;
const answers = async (path: string, value: unknown) =>
  !(await schemas(path).output.validate(value)).issues;

const usage = {
  tokens: 10,
  inputTokens: 6,
  outputTokens: 3,
  cachedTokens: 1,
  requests: 1,
  cliTurns: 0,
  billedUsd: null,
  equivalentUsd: 0,
  unpricedRequests: 1,
  estimatedRequests: 0,
};
const point = {
  date: '2026-12-29T00:00:00-03:00',
  inputTokens: 6,
  outputTokens: 3,
  cachedTokens: 1,
  requests: 1,
  billedUsd: null,
  equivalentUsd: 0,
  billedByProvider: { [connection]: null },
  equivalentByProvider: { device: 0 },
};

describe('the M8 contract (contract 0.9)', () => {
  it('has 8 queries and 4 commands; the export, the ports and the processes stay here', () => {
    const paths = Object.keys(all);
    expect(paths).toHaveLength(12);
    expect(paths.filter((path) => all[path]?.kind === 'command')).toEqual([
      'reports.export',
      'usage.setAlertRule',
      'status.syncNow',
      'status.openPort',
    ]);
    expect(paths.filter((path) => all[path]?.access === 'local-only')).toEqual([
      'reports.export',
      'status.openPort',
      'status.processes',
    ]);
  });

  it('marks what a reader thread answers, and every report changes with the ledger', () => {
    const reports = Object.entries(all).filter(([path]) => /^(reports|usage)\./.test(path));
    for (const [path, entry] of reports.filter(([, entry]) => entry.kind === 'query')) {
      expect(resolveMeta(entry).topics({}), path).toContain('usage');
      expect(entry.heavy, path).toBe(path !== 'reports.limits');
    }
  });

  it('refuses unknown fields and an unknown range', async () => {
    expect(await accepts('reports.usage', { range: '7d', agentId: ids.agent })).toBe(true);
    for (const bad of [{}, { range: '1y' }, { range: '7d', sql: 'x' }, { range: '7d', agentId: 1 }])
      expect(await accepts('reports.usage', bad), JSON.stringify(bad)).toBe(false);
    expect(await accepts('usage.setAlertRule', { providerId: connection, threshold: 0.7 })).toBe(
      true,
    );
    expect(await accepts('usage.setAlertRule', { providerId: connection, threshold: 0.6 })).toBe(
      false,
    );
    expect(await accepts('status.openPort', { port: 0 })).toBe(false);
    expect(await accepts('status.syncNow', { kinds: ['forge'] })).toBe(true);
    for (const kinds of [[], ['mail']])
      expect(await accepts('status.syncNow', { kinds })).toBe(false);
  });

  it('asks for the cost of exactly one subject', async () => {
    expect(await accepts('usage.costOf', { rootRunId: ids.run })).toBe(true);
    expect(await accepts('usage.costOf', { taskId: ids.task })).toBe(true);
    expect(await accepts('usage.costOf', {})).toBe(false);
    expect(await accepts('usage.costOf', { rootRunId: ids.run, taskId: ids.task })).toBe(false);
  });

  it('answers an unknown amount with null and never leaves it out', async () => {
    expect(await answers('usage.costOf', { ...usage, truncated: false })).toBe(true);
    const { billedUsd: _billed, ...without } = usage;
    expect(await answers('usage.costOf', { ...without, truncated: false })).toBe(false);
    expect(await answers('reports.series', [point])).toBe(true);
    expect(await answers('reports.series', [{ ...point, date: '2026-12-29' }])).toBe(false);
  });
});

it('L21 §3: an alert names its connection, credential and window; only a timeout may be repeated', () => {
  const alert = M8_EVENT_CATALOGUE['usage_alert.triggered'];
  const payload = {
    providerId: connection,
    credentialId: credential,
    windowKey: '5h',
    used: 0.82,
    threshold: 0.8,
  };
  expect(alert).toMatchObject({ stored: true, audit: false });
  expect(alert.payload.safeParse(payload).success).toBe(true);
  expect(alert.payload.safeParse({ ...payload, label: 'My plan' }).success).toBe(false);
  expect(alert.payload.safeParse({ ...payload, used: null }).success).toBe(false);
  expect(
    Object.entries(M8_ERROR_CATALOGUE)
      .filter(([, entry]) => entry.retryable)
      .map(([code]) => code),
  ).toEqual(['usage.report_timeout']);
});

describe('money in reports', () => {
  /** Every key of every object below a schema, with the keys beside it. */
  function objects(schema: unknown, seen = new Set<unknown>()): string[][] {
    if (typeof schema !== 'object' || schema === null || seen.has(schema)) return [];
    seen.add(schema);
    const { shape } = schema as { shape?: Record<string, unknown> };
    const { def } = (schema as { _zod?: { def?: Record<string, unknown> } })._zod ?? {};
    const inner = Object.entries(shape ?? def ?? {}).flatMap(([, value]) =>
      Array.isArray(value) ? value.flatMap((one) => objects(one, seen)) : objects(value, seen),
    );
    return shape ? [Object.keys(shape), ...inner] : inner;
  }
  const MONEY = /usd|micro|cost|spen[dt]|price|billed|equivalent/i;
  /** A price or a limit that the user typed, a count, or an object that holds a pair. */
  const NOT_SPENT = new Set([
    'costUsd',
    'monthlyUsd',
    'monthlyLimitUsd',
    'unpricedRequests',
    'costPartial',
    'spent',
  ]);

  it.each([
    ['UsageReport', UsageReportSchema],
    ['UsagePoint', UsagePointSchema],
    ['TodayUsage', TodayUsageSchema],
    ['AgentUsageStats', AgentUsageStatsSchema],
    ['AutomationRun', AutomationRunSchema],
    ['SessionUsageRow', SessionUsageRowSchema],
  ])('L21 AC 21: %s has no amount but the two that are never added', (_name, schema) => {
    const found = objects(schema);
    const money = found.flatMap((keys) => keys.filter((k) => MONEY.test(k) && !NOT_SPENT.has(k)));
    expect(money.length).toBeGreaterThan(0);
    expect(money.filter((key) => !/^(billed|equivalent)/.test(key))).toEqual([]);
    for (const keys of found)
      for (const key of keys.filter((k) => k.startsWith('billed')))
        expect(keys).toContain(key.replace('billed', 'equivalent'));
  });
});
