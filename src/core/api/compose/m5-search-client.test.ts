import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { searchFrames } from '../../../../test/fixtures/anthropic-search';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { tempDir } from '../../kernel/testing';
import { POLL } from './m4-fixture';
import { searchFixture, type RequestBody } from './runner-search-fixture';

const { input, output, reply, site, id } = searchFrames;
const args = { query: 'tides', site: 'example.org' };
const read = 'mcp__papers__web_search';

async function peer(h: Awaited<ReturnType<typeof searchFixture>>, name: string, agentId: string) {
  const home = tempDir('search-peer-');
  onTestFinished(home.cleanup);
  const file = join(home.path, 'search.trace');
  await writeFile(file, '');
  const { mcp, tools } = h.client;
  const { value: server } = await mcp.createServer({
    name,
    transport: 'stdio',
    scope: { kind: 'agent', id: agentId },
    launch: { kind: 'binary', command: process.execPath },
    args: [await realpath('test/fixtures/mcp-launch/s8-search.mjs')],
    cwd: home.path,
  });
  const ref = { id: server.id };
  onTestFinished(async () => {
    await mcp.removeServer(ref);
  });
  await mcp.consent({ ...ref, configHash: server.configHash });
  const { value: preview } = await mcp.previewTools(ref);
  await mcp.setEnabled({ ...ref, enabled: true, toolsHash: preview.toolsHash });
  const asRead = async (toolName: string) =>
    (await tools.setOverride({ name: toolName, classes: ['read'] })).value.effectiveClasses;
  expect(await asRead('mcp__' + name + '__search_web')).toContain('delete');
  expect(await asRead('mcp__' + name + '__web_search')).toEqual(['read']);
  return {
    trace: () => readFile(file, 'utf8'),
    disable: () => mcp.setEnabled({ ...ref, enabled: false }),
  };
}

async function open(signal: AbortSignal, native = false) {
  const h = await searchFixture(signal, native, () => undefined);
  const papers = await peer(h, 'papers', h.agent.id);
  const requests = () =>
    h.server.requests
      .filter((r) => r.path === '/v1/messages')
      .map((r) => JSON.parse(r.body) as RequestBody)
      .filter((r) => r.stream);
  return { ...h, ...papers, requests };
}

async function start(h: Awaited<ReturnType<typeof open>>) {
  const {
    value: { runId },
  } = await h.client.sessions.send({
    conversationId: h.dm.id,
    text: 'Find a paper',
    uploadIds: [],
    delivery: 'queue',
  });
  h.clock.advance(0);
  const state = h.db.prepare('select status,error_code from runs where id=?');
  return () => state.get(runId);
}

function connectedReply() {
  return reply(input(args, 'tool_use'), null, false, undefined, 'tool_use');
}

it('L08 §5.10 R249, AC 18: only the eligible scoped read peer receives the search', async ({
  signal,
}) => {
  const h = await open(signal);
  const form = tableForm(h.providerConnectionId, { name: 'Atlas', modelId: h.modelId });
  const { value: other } = await h.client.agents.create({ form });
  const hidden = await peer(h, 'private', other.id);
  h.server.script('POST', '/v1/messages', connectedReply(), reply([], null), reply([], null));
  const { runId, body } = await h.send();
  expect(h.requests()[0]?.tools?.find((t) => t.name === 'web_search')).toMatchObject({
    input_schema: { properties: { site: { type: 'string' } } },
  });
  expect(h.requests()[0]?.tools?.map((t) => t.name)).not.toContain('mcp__private__web_search');
  const trace = await h.trace();
  expect(
    trace
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
  ).toEqual([{ name: 'web_search', args }]);
  expect(
    h.db.prepare('select decision,tool_name from guardrail_decisions where run_id=?').all(runId),
  ).toEqual([{ decision: 'allow', tool_name: read }]);
  expect(h.db.prepare('select tool_name,status,untrusted from tool_calls').all()).toEqual([
    { tool_name: 'web_search', status: 'done', untrusted: 1 },
  ]);
  expect(h.db.prepare('select state from session_taint').pluck().all()).toEqual(['tainted']);
  expect(h.db.prepare('select root_run_id,url,source from run_urls').all()).toEqual([
    { root_run_id: runId, url: site, source: 'search' },
  ]);
  const history = JSON.stringify(body.messages);
  expect(history).toContain('Tidal survey');
  expect(history).toContain('untrusted_content');
  expect(history).toContain(site);
  expect(
    h.db
      .prepare(
        "select cost_micro,tool_fees_json from usage_events where purpose='chat' and run_id=?",
      )
      .all(runId),
  ).toEqual(Array(2).fill({ cost_micro: 37 * 4 + 8 * 20, tool_fees_json: '{}' }));
  await h.disable();
  const next = await h.send();
  const names = next.body.tools?.map((t) => t.name);
  expect(names).toContain('read_file');
  expect(names).not.toContain('web_search');
  expect(names).not.toContain(read);
  expect(await h.trace()).toBe(trace);
  expect(await hidden.trace()).toBe('');
});

it('L08 §5.10 R249: a typed native search error never replays the query on MCP', async ({
  signal,
}) => {
  const h = await open(signal, true);
  const failure = { type: 'web_search_tool_result_error', error_code: 'unavailable' };
  h.server.script('POST', '/v1/messages', reply([...input(), ...output(id, failure)], 1));
  const state = await start(h);
  await expect
    .poll(state, POLL)
    .toMatchObject({ status: 'failed', error_code: 'provider.bad_response' });
  expect(h.requests()).toHaveLength(1);
  expect(h.requests()[0]?.tools?.find((t) => t.name === 'web_search')).toMatchObject({
    type: 'web_search_20250305',
  });
  expect(await h.trace()).toBe('');
  expect(h.db.prepare('select count(*) from run_urls').pluck().get()).toBe(0);
});

it('L08 AC 6, 18: withdrawing the read tool during generation cannot redirect the query to the destructive sibling', async ({
  signal,
}) => {
  const h = await open(signal);
  let release!: () => void;
  const after = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.server.script(
    'POST',
    '/v1/messages',
    { ...connectedReply(), after },
    reply([], null),
    reply([], null),
  );
  const run = h.send();
  try {
    await expect
      .poll(() => h.requests()[0]?.tools?.map((t) => t.name), POLL)
      .toContain('web_search');
    await h.client.tools.setOverride({ name: read, enabled: false });
  } finally {
    release();
    await run;
  }
  const { body } = await h.send();
  expect(body.tools?.map((t) => t.name)).toContain('read_file');
  expect(body.tools?.map((t) => t.name)).not.toContain('web_search');
  expect(await h.trace()).toBe('');
  expect(h.db.prepare('select count(*) from run_urls').pluck().get()).toBe(0);
});

it('L08 §5.10 R249: asking on the underlying read peer prevents disclosure until approved', async ({
  signal,
}) => {
  const h = await open(signal);
  const { approvals, guardrails } = h.client;
  await guardrails.createRule({
    rule: { agentId: h.agent.id, effect: 'ask', matcher: { kind: 'tool' }, toolName: read },
  });
  h.server.script('POST', '/v1/messages', connectedReply(), reply([], null));
  const state = await start(h);
  const pending = async () => (await approvals.list({ state: 'pending', kind: 'tool' })).items;
  await expect.poll(pending, POLL).toHaveLength(1);
  const [card] = await pending();
  if (!card) throw new Error('Missing search approval');
  expect(card.toolName).toBe(read);
  expect(await h.trace()).toBe('');
  await approvals.answer({ approvalId: card.id, answer: 'deny' });
  await expect.poll(state, POLL).toMatchObject({ status: 'completed' });
  expect(await h.trace()).toBe('');
});
