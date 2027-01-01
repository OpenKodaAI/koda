import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import type { SearchRequest } from '../../provider-net';
import { defineTool } from '../registry/spec';
import { toolHarness, type ToolHarness } from '../testing/harness';
import { connectedSearchSpec, type ConnectedSearchPort, type SearchCandidate } from './connected';
import { webSearchTool } from './web-search';

const candidate: SearchCandidate = {
  name: 'papers__search_web',
  tool: 'search_web',
  accountId: 'acc_exact',
  serverId: 'mcp_papers',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' }, max_results: { type: 'integer' } },
  },
  classes: ['read', 'network'],
  configHash: 'configuration',
  hash: 'definition',
};
const url = 'https://example.org/news';
const execute = vi.fn<ConnectedSearchPort['call']>();
let t: MigratedTestDb, h: ToolHarness, request: SearchRequest;
let available: SearchCandidate[];
let decision: 'allow' | 'ask' | 'deny';
const offer = () => h.pipeline.search.connected?.(request);
const urls = () => t.db.conn.prepare('select url from run_urls').pluck().all();
function requested(args: unknown = { query: 'news' }) {
  const call = h.call('web_search', args);
  const offered = offer();
  expect(offered).toBeDefined();
  offered?.bind(call.providerCallId ?? '');
  t.db.conn.prepare("update steps set status='done' where id=?").run(request.stepId);
  return call;
}

beforeEach(() => {
  t = migratedTestDb();
  decision = 'allow';
  available = [candidate];
  execute.mockReset().mockResolvedValue({ results: [{ url, title: 'News' }] });
  const native = webSearchTool();
  const spec = defineTool({
    ...native,
    classes: ['read', 'network'],
    timeout: native.timeout!,
    available: () => false,
    execute: async () => {
      throw new KodaError('tool.unavailable');
    },
  });
  h = toolHarness(t, {
    specs: [connectedSearchSpec(t.db, spec, { candidates: () => available, call: execute })],
    decide: (input) => ({ decision: input.toolName === candidate.name ? decision : 'allow' }),
  });
  request = {
    runId: h.runId,
    agentId: h.agentId,
    sessionId: h.sessionId,
    stepId: t.ids.next('stp'),
    signal: new AbortController().signal,
    modelId: 'prv_1:m',
  };
  t.db.conn
    .prepare(
      "insert into steps(id,run_id,session_id,ord,kind,status,created_at) values (?,?,?,0,'model','running',0)",
    )
    .run(request.stepId, h.runId, h.sessionId);
});
afterEach(() => t.close());

it('L08 AC 6: no implicit destination from no grant, ambiguity, unsafe classes, name guesses or incompatible inputs', () => {
  for (const list of [
    [],
    [candidate, { ...candidate, accountId: 'acc_second' }],
    [{ ...candidate, tool: 'search' }],
    [{ ...candidate, tool: 'my_web_search' }],
    [{ ...candidate, inputSchema: { type: 'object' } }],
    ...(['execute', 'write', 'send', 'delete', 'publish', 'spend'] as const).map((cls) => [
      { ...candidate, classes: [cls] },
    ]),
  ]) {
    available = list;
    expect(offer()).toBeUndefined();
  }
  available = [candidate];
  for (const patch of [
    { agentId: 'other' },
    { runId: 'other' },
    { sessionId: 'other' },
    { modelId: 'other' },
    { stepId: 'other' },
    { signal: AbortSignal.abort() },
  ])
    expect(h.pipeline.search.connected?.({ ...request, ...patch })).toBeUndefined();
  h.kill.engaged = true;
  expect(offer()).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
});

it.each(['accountId', 'serverId', 'configHash', 'hash', 'name'] as const)(
  'L08 §5.10 R1350: a change to %s invalidates a pending approval',
  async (field) => {
    decision = 'ask';
    const call = requested();
    const outcome = h.pipeline.run(call, request.signal);
    await expect.poll(() => h.approvals.raised.length).toBe(1);
    available = [{ ...candidate, [field]: 'changed' }];
    h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    expect((await outcome).status).toBe('failed');
    expect(execute).not.toHaveBeenCalled();
    expect(urls()).toEqual([]);
  },
);

it('L08 AC 2: filters, secret references and account injection cannot bypass input validation', async () => {
  const offered = offer();
  const calls = [
    { query: 'news', site: 'site.example' },
    { query: 'secret://field' },
    { query: 'news', koda_account: 'other' },
  ].map((args) => h.call('web_search', args));
  for (const call of calls) offered?.bind(call.providerCallId ?? '');
  t.db.conn.prepare("update steps set status='done' where id=?").run(request.stepId);
  const outcomes = await h.pipeline.runStep(calls, request.signal);
  expect(outcomes.map((o) => o.errorCode)).toEqual([
    'tool.invalid_input',
    'tool.secret_ref_not_accepted',
    'tool.invalid_input',
  ]);
  expect(execute).not.toHaveBeenCalled();
});

it('L08 §5.10: the policy judges the actual tool and exact destination arguments', async () => {
  decision = 'deny';
  const result = await h.pipeline.run(requested(), request.signal);
  expect(result.status).toBe('denied');
  expect(h.guard.inputs.at(-1)).toMatchObject({
    toolName: candidate.name,
    args: { query: 'news', max_results: 8 },
  });
  expect(execute).not.toHaveBeenCalled();
});

it('L09 AC 22: one approved call records only returned URLs and one untrusted result', async () => {
  decision = 'ask';
  const call = requested();
  const outcome = h.pipeline.run(call, request.signal);
  await expect.poll(() => h.approvals.raised.length).toBe(1);
  h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
  const result = await outcome;
  expect(result.status).toBe('done');
  expect(result.modelResult).toContain('source="web_search"');
  expect(h.taint.untrusted).toHaveLength(1);
  expect(urls()).toEqual([url]);
  await h.pipeline.run(call, request.signal);
  expect(execute).toHaveBeenCalledTimes(1);
});

it('L08 §5.10: a revoked grant discards the result before recording URLs', async () => {
  execute.mockImplementation(async () => {
    available = [];
    return { results: [{ url }] };
  });
  const result = await h.pipeline.run(requested(), request.signal);
  expect(result.status).toBe('failed');
  expect(result.modelResult).not.toContain(url);
  expect(h.taint.untrusted).toEqual([]);
  expect(urls()).toEqual([]);
});

it('L09 §5.6.1: external instructions require the exact verified delivery account', () => {
  t.db.conn
    .prepare("update runs set instruction_source='external',input_message_id='msg' where id=?")
    .run(h.runId);
  const key = 'acc_exact:room:sender';
  available = [{ ...candidate, integration: () => null }];
  expect(offer()).toBeUndefined();
  t.db.conn
    .prepare("update conversations set origin='bridge',external_thread_key=? where id=?")
    .run(key, h.conversationId);
  t.db.conn
    .prepare("insert into engine_external_deliveries values(?,'id',?,?,'msg','external')")
    .run(key, h.conversationId, h.runId);
  expect(offer()).toBeDefined();
  available = [{ ...candidate, accountId: 'acc_ex', integration: () => null }];
  expect(offer()).toBeUndefined();
});

it('L08 §5.10: transport diagnostics cannot escape through failed tool output', async () => {
  execute.mockRejectedValueOnce(new Error('raw connection diagnostic'));
  const result = await h.pipeline.run(requested(), request.signal);
  expect(result.status).toBe('failed');
  expect(JSON.stringify([result, h.session.events(h.sessionId)])).not.toContain(
    'raw connection diagnostic',
  );
  expect(urls()).toEqual([]);
});
it('L08 §5.10: no local execution without a matching live model offer', async () => {
  const result = await h.pipeline.run(h.call('web_search', { query: 'invented' }), request.signal);
  expect(result.status).toBe('failed');
  expect(execute).not.toHaveBeenCalled();
});
it('L08 §5.10: an abort before dispatch invalidates the lookup', async () => {
  const call = requested();
  const result = await h.pipeline.run(call, AbortSignal.abort());
  expect(result.status).toBe('cancelled');
  expect(execute).not.toHaveBeenCalled();
});

it('L08 §5.10: an old approval cannot consume a later offer reusing the provider call id', async () => {
  decision = 'ask';
  const call = requested();
  const outcome = h.pipeline.run(call, request.signal);
  await expect.poll(() => h.approvals.raised.length).toBe(1);
  request = { ...request, stepId: t.ids.next('stp') };
  available = [{ ...candidate, accountId: 'acc_later' }];
  t.db.conn
    .prepare(
      "insert into steps(id,run_id,session_id,ord,kind,status,created_at) values (?,?,?,2,'model','running',0)",
    )
    .run(request.stepId, h.runId, h.sessionId);
  const later = offer();
  expect(later).toBeDefined();
  later?.bind(call.providerCallId ?? '');
  t.db.conn.prepare("update steps set status='done' where id=?").run(request.stepId);
  h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
  expect((await outcome).status).toBe('failed');
  expect(execute).not.toHaveBeenCalled();
});

it('L04 §5.9: connected availability cannot grant native execution to an unsupported profile', () => {
  expect(offer()).toBeDefined();
  expect(h.pipeline.search.enabled(request)).toBe(false);
});
