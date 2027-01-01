import { afterEach, expect, it, vi } from 'vitest';
import { searchFrames } from '../../../../test/fixtures/anthropic-search';
import { searchFixture, type RequestBody } from './runner-search-fixture';
import * as web from './runner-web';
import type { SearchCandidate, ConnectedSearchPort } from './connected-search';

const { site, input, reply } = searchFrames;
const candidate: SearchCandidate = {
  tool: 'web_search',
  name: 'mcp__papers__web_search',
  serverId: 'mcp_papers',
  accountId: null,
  hash: 'h',
  configHash: 'c',
  classes: ['network'],
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
};

afterEach(() => vi.restoreAllMocks());

function install(candidates: ConnectedSearchPort['candidates'] = () => [candidate]) {
  const call = vi.fn<ConnectedSearchPort['call']>(async () => ({
    results: [{ url: site + '#section', title: 'Connected paper', snippet: 'Tide study.' }],
  }));
  const original = web.webTools;
  vi.spyOn(web, 'webTools').mockImplementation((k, deps) =>
    original(k, { ...deps, connectedSearch: { candidates, call } }),
  );
  return call;
}

it('L08 §5.10 R249: a connected search reaches the SDK, audit, same-model citation, root URLs and taint without native fees', async ({
  signal,
}) => {
  const call = install();
  let count = 0;
  const h = await searchFixture(signal, false, (r) => {
    if (r.path !== '/v1/messages' || !(JSON.parse(r.body) as RequestBody).stream) return;
    return ++count === 1
      ? reply(input({ query: 'tides' }, 'tool_use'), null, false, undefined, 'tool_use')
      : reply([], null);
  });
  const { runId, body } = await h.send();
  const requests = h.server.requests
    .filter((r) => r.path === '/v1/messages')
    .map((r) => JSON.parse(r.body) as RequestBody)
    .filter((r) => r.stream);
  const declared = requests[0]?.tools?.find((t) => t.name === 'web_search');
  expect(declared).toMatchObject({ input_schema: { properties: { query: { type: 'string' } } } });
  expect(JSON.stringify(declared)).not.toContain('recency_days');
  expect(call).toHaveBeenCalledExactlyOnceWith(
    candidate,
    { query: 'tides' },
    expect.objectContaining({ runId, agentId: h.agent.id }),
  );
  expect(
    h.db.prepare('select decision,tool_name from guardrail_decisions where run_id=?').all(runId),
  ).toEqual([{ decision: 'allow', tool_name: candidate.name }]);
  expect(h.db.prepare('select tool_name,status,untrusted from tool_calls').all()).toEqual([
    { tool_name: 'web_search', status: 'done', untrusted: 1 },
  ]);
  expect(h.db.prepare('select state from session_taint').pluck().all()).toEqual(['tainted']);
  expect(h.db.prepare('select root_run_id,url,source from run_urls').all()).toEqual([
    { root_run_id: runId, url: site, source: 'search' },
  ]);
  const history = JSON.stringify(body.messages);
  expect(history).toContain('Connected paper');
  expect(history).toContain('untrusted_content');
  expect(history).toContain(site);
  expect(history).not.toContain('tides');
  expect(
    h.db
      .prepare("select tool_fees_json from usage_events where purpose='chat' and run_id=?")
      .pluck()
      .all(runId),
  ).toEqual(['{}', '{}']);
});

it('L08 §5.10 R249: admitted native search takes priority over a connected option', async ({
  signal,
}) => {
  const call = install();
  const h = await searchFixture(signal, true);
  const { body } = await h.send(true);
  expect(body.tools?.find((t) => t.name === 'web_search')).toMatchObject({
    type: 'web_search_20250305',
  });
  expect(call).not.toHaveBeenCalled();
});

it('L08 AC 6: an ask on the alias in policy withholds even a compatible connected search', async ({
  signal,
}) => {
  const call = install();
  const h = await searchFixture(signal, false);
  await h.client.guardrails.createRule({
    rule: { agentId: h.agent.id, effect: 'ask', matcher: { kind: 'tool' }, toolName: 'web_search' },
  });
  const { body } = await h.send();
  expect(body.tools?.map((t) => t.name)).not.toContain('web_search');
  expect(call).not.toHaveBeenCalled();
});
