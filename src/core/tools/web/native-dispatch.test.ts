import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import type { SearchReceipt } from '../../provider-net';
import { setOverride } from '../registry/overrides';
import { defineTool } from '../registry/spec';
import { toolHarness, type ToolHarness } from '../testing/harness';
import { webSearchTool } from './web-search';

let t: MigratedTestDb, h: ToolHarness, receipt: SearchReceipt;
let decision: 'ask' | 'allow' | 'deny';
const execute = vi.fn(async (): Promise<never> => {
  throw new KodaError('tool.unavailable');
});
beforeEach(() => {
  t = migratedTestDb();
  decision = 'allow';
  execute.mockClear();
  const native = webSearchTool();
  const spec = defineTool({
    ...native,
    classes: ['read', 'network'],
    timeout: native.timeout!,
    available: () => true,
    execute,
  });
  h = toolHarness(t, {
    specs: [spec],
    decide: () => ({ decision, reasonCodes: decision === 'allow' ? [] : ['rule'] }),
  });
  const stepId = t.ids.next('stp');
  t.db.conn
    .prepare(
      "insert into steps(id,run_id,session_id,ord,kind,status,created_at) values (?,?,?,0,'model','running',0)",
    )
    .run(stepId, h.runId, h.sessionId);
  receipt = {
    stepId,
    sessionId: h.sessionId,
    agentId: h.agentId,
    runId: h.runId,
    modelId: 'provider:model',
    signal: new AbortController().signal,
    callId: 'srvtoolu_first',
    query: 'tides',
    results: [{ url: 'https://EXAMPLE.org:443/paper?a=1#details', title: 'Paper' }],
  };
});
afterEach(() => t.close());

const urls = () => t.db.conn.prepare('select root_run_id,url,source from run_urls').all();
const calls = () =>
  t.db.conn
    .prepare(
      'select step_id,provider_call_id,status,tool_name,args_json,result_preview from tool_calls',
    )
    .all();
it('L09 §5.15: admission precedes a server search, and its settled step owns one URL, audit, envelope and taint', async () => {
  const s = h.pipeline.search;
  expect(s.enabled(receipt)).toBe(true);
  expect(h.guard.inputs).toMatchObject([
    { toolName: 'web_search', args: {}, classes: ['read', 'network'] },
  ]);
  expect(calls()).toEqual([]);
  await s.completed(receipt);
  expect(execute).not.toHaveBeenCalled();
  expect(calls()).toMatchObject([
    {
      status: 'done',
      tool_name: 'web_search',
      provider_call_id: receipt.callId,
      args_json: expect.stringContaining('tides'),
      result_preview: expect.stringContaining('Paper'),
    },
  ]);
  expect(h.types()).toContain('tool.finished');
  expect(h.guard.decisions).toHaveLength(1);
  expect(h.taint.untrusted).toMatchObject([{ sessionId: h.sessionId, source: 'web_search' }]);
  expect(urls()).toEqual([
    { root_run_id: h.runId, url: 'https://example.org/paper?a=1', source: 'search' },
  ]);
  expect(t.db.conn.prepare("select ord from steps where kind='tool'").pluck().get()).toBe(1);
  await s.completed(receipt);
  expect(calls()).toHaveLength(1);
  expect(h.taint.untrusted).toHaveLength(1);
  expect(h.guard.decisions).toHaveLength(1);
  await expect(s.completed({ ...receipt, query: 'other query' })).rejects.toMatchObject({
    code: 'provider.bad_response',
  });
});
it.each(['ask', 'deny'] as const)(
  'L09 §5.2: %s withholds the declaration and cannot receive a result',
  async (mode) => {
    decision = mode;
    expect(h.pipeline.search.enabled(receipt)).toBe(false);
    await expect(h.pipeline.search.completed(receipt)).rejects.toBeInstanceOf(KodaError);
    expect(urls()).toEqual([]);
    expect(h.taint.untrusted).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  },
);
it('L09 §5.15: rechecks active run identity, kill and cancellation before consuming vendor facts', async () => {
  const s = h.pipeline.search;
  expect(s.enabled(receipt)).toBe(true);
  expect(s.enabled({ ...receipt, sessionId: t.ids.next('ses') })).toBe(false);
  expect(s.enabled({ ...receipt, signal: AbortSignal.abort() })).toBe(false);
  h.kill.engaged = true;
  expect(s.enabled(receipt)).toBe(false);
  await expect(s.completed(receipt)).rejects.toBeInstanceOf(KodaError);
  h.kill.engaged = false;
  t.db.conn.prepare("update steps set status='failed' where id=?").run(receipt.stepId);
  expect(s.enabled(receipt)).toBe(false);
  expect(urls()).toEqual([]);
  expect(calls()).toEqual([]);
});

it('L08 §5.3: native and ordinary calls share the same per-step ceiling', async () => {
  const s = h.pipeline.search;
  expect(s.enabled(receipt)).toBe(true);
  await s.completed(receipt);
  expect(s.remaining(receipt)).toBe(15);
  const ordinary = Array.from({ length: 16 }, (_, i) => h.call('unknown_tool', { i }));
  const results = await h.pipeline.runStep(ordinary, receipt.signal);
  expect(results.at(-2)?.errorCode).toBe('tool.not_found');
  expect(results.at(-1)?.errorCode).toBe('tool.too_many_calls');
});
it('L09 §5.2: a restriction introduced after dispatch discards the result without asking to repeat the search', async () => {
  const s = h.pipeline.search;
  expect(s.enabled(receipt)).toBe(true);
  decision = 'ask';
  await expect(s.completed(receipt)).rejects.toMatchObject({ code: 'guardrail.denied' });
  expect(calls()).toEqual([]);
  expect(urls()).toEqual([]);
  expect(execute).not.toHaveBeenCalled();
});

it('L08 §5.3: admission sees the same signed class additions as a pending receipt', async () => {
  await setOverride(
    { db: t.db, feed: t.feed, events: h.events, covered: h.covered.covered, registry: h.registry },
    { name: 'web_search', classes: ['read', 'network', 'send'] },
  );
  const s = h.pipeline.search;
  expect(s.enabled(receipt)).toBe(true);
  await s.completed(receipt);
  expect(h.guard.inputs).toHaveLength(2);
  for (const check of h.guard.inputs) expect(check.classes).toContain('send');
});
it('L08 §5.10: a retry cannot replace evidence under the same provider call id', async () => {
  const s = h.pipeline.search;
  expect(s.enabled(receipt)).toBe(true);
  await s.completed(receipt);
  const retry = { ...receipt, signal: new AbortController().signal };
  expect(s.enabled(retry)).toBe(true);
  await expect(
    s.completed({ ...retry, results: [{ url: 'https://example.org/elsewhere' }] }),
  ).rejects.toMatchObject({ code: 'provider.bad_response' });
  expect(calls()).toHaveLength(1);
  expect(urls()).toHaveLength(1);
});
it('L08 §5.10: history grants require completed steps from the same session, agent and billed model', async () => {
  const s = h.pipeline.search;
  expect(s.enabled(receipt)).toBe(true);
  await s.completed(receipt);
  const local = String(
    t.db.conn.prepare("select step_id from tool_calls where tool_name='web_search'").pluck().get(),
  );
  expect(s.allowHistory(receipt, local)).toBe(false);
  const event = t.ids.next('use');
  t.db.conn
    .prepare(
      `insert into usage_events (id,at,started_at,idempotency_key,purpose,runtime,source,
      provider_brand,provider_label,model_id,model_slug,model_label,cost_source,status,local_bucket,local_weekday)
    values (?,0,0,'search-usage','chat','native','api','anthropic','Anthropic',?,'m','Model','none','ok','2026-01-01T00',3)`,
    )
    .run(event, receipt.modelId);
  t.db.conn
    .prepare("update steps set status='done',usage_event_id=? where id=?")
    .run(event, receipt.stepId);
  const stepId = t.ids.next('stp');
  t.db.conn
    .prepare(
      "insert into steps(id,run_id,session_id,ord,kind,status,created_at) values (?,?,?,2,'model','running',0)",
    )
    .run(stepId, h.runId, h.sessionId);
  const next = { ...receipt, stepId };
  expect(s.allowHistory(next, receipt.callId)).toBe(false);
  expect(s.allowHistory(next, local)).toBe(true);
  expect(s.allowHistory({ ...next, modelId: 'provider:alternate' }, local)).toBe(false);
  expect(s.allowHistory({ ...next, agentId: t.ids.next('agt') }, local)).toBe(false);
  expect(s.allowHistory({ ...next, sessionId: t.ids.next('ses') }, local)).toBe(false);
  expect(s.remaining(next)).toBe(16);
});
it('L08 §5.10: exact retries compare the complete redacted blob after the preview', async () => {
  const s = h.pipeline.search;
  const long = {
    ...receipt,
    results: Array.from({ length: 8 }, (_, i) => ({
      title: 'p'.repeat(400),
      url: 'https://example.org/case/' + i,
    })),
  };
  expect(s.enabled(long)).toBe(true);
  await s.completed(long);
  await s.completed(long);
  expect(calls()).toHaveLength(1);
  await expect(s.completed({ ...long, results: long.results.slice(0, -1) })).rejects.toMatchObject({
    code: 'provider.bad_response',
  });
  expect(urls()).toHaveLength(8);
});
