import { o200kCount } from '../../context';
import { prefixCache } from '../../../../test/fixtures/anthropic-prefix';
import { expect, it } from 'vitest';
import { searchFrames, compactionAttempts } from '../../../../test/fixtures/anthropic-search';
import { searchFixture as open, fallback, type RequestBody } from './runner-search-fixture';

const { id, site } = searchFrames;

it('L08 §5.10: one admitted provider search reaches audit, provenance, ledger and same-model replay once', async ({
  signal,
}) => {
  const { db, send } = await open(signal);
  const { runId, body } = await send(true);
  expect(body.tools?.find((t) => t.name === 'web_search')).toMatchObject({
    type: 'web_search_20250305',
    max_uses: 16,
  });
  const calls = () =>
    db
      .prepare('select provider_call_id,tool_name,args_json,result_preview,status from tool_calls')
      .all();
  expect(calls()).toMatchObject([
    {
      provider_call_id: id,
      tool_name: 'web_search',
      args_json: expect.stringContaining('tides'),
      result_preview: expect.stringContaining('Paper'),
      status: 'done',
    },
  ]);
  expect(
    db.prepare('select decision,tool_name from guardrail_decisions where run_id=?').all(runId),
  ).toEqual([{ decision: 'allow', tool_name: 'web_search' }]);
  expect(db.prepare('select state from session_taint').pluck().all()).toEqual(['tainted']);
  expect(db.prepare('select root_run_id,source,url from run_urls').all()).toEqual([
    { root_run_id: runId, source: 'search', url: site },
  ]);
  expect(
    db
      .prepare(
        "select input_tokens,output_tokens,cost_micro,tool_fees_json from usage_events where run_id=? and purpose='chat'",
      )
      .all(runId),
  ).toEqual([
    {
      input_tokens: 37,
      output_tokens: 8,
      cost_micro: 37 * 4 + 8 * 20 + 10000,
      tool_fees_json: JSON.stringify({ web_search: 1 }),
    },
  ]);
  const answer = db
    .prepare("select text,blocks from messages where run_id=? and author_kind='agent'")
    .all(runId);
  expect(JSON.stringify(answer)).toContain('New finding.');
  expect(JSON.stringify(answer)).toContain(site);
  expect(JSON.stringify([...answer, ...calls()])).not.toContain('opaque-');
  const next = await send();
  const history = JSON.stringify(next.body.messages);
  expect(history).toContain('source=\\"web_search');
  expect(history).toContain('Paper');
  expect(history).not.toContain('tides');
  expect(history).not.toContain(id);
  expect(history).not.toContain('opaque-');
  expect(calls()).toHaveLength(1);
  expect(
    db
      .prepare(
        "select sum(json_extract(tool_fees_json,'$.web_search')) from usage_events where purpose='chat'",
      )
      .pluck()
      .get(),
  ).toBe(1);
});
it('L04 §5.9: a fallback cannot inherit another model’s search evidence', async ({ signal }) => {
  const { send, useFallback, db } = await open(signal);
  await send(true);
  await useFallback();
  const { body } = await send();
  expect(body.model).toBe(fallback);
  const history = JSON.stringify(body.messages);
  expect(history).toContain('New finding.');
  expect(history).not.toContain('source=\\"web_search');
  expect(history).not.toContain('yesterday');
  expect(history).not.toContain('tides');
  expect(history).not.toContain(id);
  expect(db.prepare('select count(*) from tool_calls').pluck().get()).toBe(1);
});
it('L07 AC 27: compaction after switching models keeps native search receipts out of every summary attempt', async ({
  signal,
}) => {
  const h = await open(signal);
  await h.send(true);
  await h.send(false, ' pear'.repeat(4000));
  await h.client.providers.setModelEnabled({ modelId: h.fallbackModelId, enabled: true });
  await h.client.conversations.switchModel({
    id: h.dm.id,
    modelId: h.fallbackModelId,
    providerConnectionId: h.providerConnectionId,
  });
  h.window(h.fallbackModelId);
  const start = h.server.requests.length;
  h.server.script('POST', '/v1/messages', ...compactionAttempts(fallback));
  const { value } = await h.client.context.compact({ conversationId: h.dm.id });
  await expect
    .poll(() =>
      h.db.prepare('select status from compactions where id=?').pluck().get(value.compactionId),
    )
    .not.toBe('running');
  const summaries = h.server.requests
    .slice(start)
    .filter((r) => r.path === '/v1/messages')
    .map((r) => JSON.parse(r.body) as RequestBody)
    .filter((b) => !b.stream);
  expect(summaries.length).toBeGreaterThanOrEqual(4);
  expect(summaries.every((s) => s.model === fallback)).toBe(true);
  const text = JSON.stringify(summaries.map((s) => s.messages));
  expect(text).toContain('New finding.');
  expect(text.includes('yesterday')).toBe(false);
  expect(text.includes('tides')).toBe(false);
  expect(
    h.db.prepare('select status,tainted from compactions where id=?').get(value.compactionId),
  ).toMatchObject({ status: 'applied', tainted: 1 });
});

it.for(['ask', 'disabled'])(
  'L09 §5.2: %s withholds native search at the HTTP boundary',
  async (mode, { signal }) => {
    const { client, agent, send, db } = await open(signal, mode !== 'disabled');
    if (mode === 'ask')
      await client.guardrails.createRule({
        rule: {
          agentId: agent.id,
          effect: 'ask',
          matcher: { kind: 'tool' },
          toolName: 'web_search',
        },
      });
    const { body } = await send();
    expect(body.tools?.length).toBeGreaterThan(0);
    expect(body.tools?.map((t) => t.name)).not.toContain('web_search');
    expect(db.prepare('select count(*) from tool_calls').pluck().get()).toBe(0);
  },
);

it('L07 AC 25: actual cache prefixes supply at least 70% of each later input and match the ledger', async ({
  signal,
}) => {
  const { calls, route } = prefixCache(o200kCount);
  const { db, send } = await open(signal, true, route);
  const { runId } = await send();
  expect(calls).toHaveLength(3);
  expect(calls[0]?.read).toBe(0);
  const ledger = db
    .prepare(
      `select cache_read_tokens as read,
    input_tokens + cache_read_tokens + cache_write_5m_tokens + cache_write_1h_tokens as total
    from usage_events where run_id=? and purpose='chat' order by rowid`,
    )
    .all(runId);
  expect(ledger).toEqual(calls);
  for (const call of calls.slice(1)) expect(call.read / call.total).toBeGreaterThanOrEqual(0.7);
  if (process.env['KODA_CONTEXT_PERF'] === '1') console.warn('L07 prefix reuse', calls);
});
