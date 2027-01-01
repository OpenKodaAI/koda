import { expect, it } from 'vitest';
import { compactionAttempts, searchFrames } from '../../../../test/fixtures/anthropic-search';
import { fallback, searchFixture, type RequestBody } from './runner-search-fixture';

const { input, output, reply, receipt, id, start, delta, end } = searchFrames;
const path = '/v1/messages';
const marker = 'WatercolourEdition';
type Fixture = Awaited<ReturnType<typeof searchFixture>>;
function latest(h: Fixture) {
  const call = h.db
    .prepare(
      'select step_id,result_blob,status,untrusted,error_code from tool_calls order by rowid desc limit 1',
    )
    .get() as {
    step_id: string;
    result_blob: string | null;
    status: string;
    untrusted: number;
    error_code: string | null;
  };
  return call;
}
async function seeded(signal: AbortSignal) {
  const h = await searchFixture(signal, true, () => undefined);
  const results = Array.from({ length: 6 }, (_, i) => ({
    ...receipt,
    url: receipt.url + i,
    title: marker + ' meadow'.repeat(60),
  }));
  h.server.script('POST', path, reply([...input(), ...output(id, results)]));
  await h.send();
  const root = latest(h);
  expect(root.result_blob).toMatch(/^blb_/);
  return { h, root };
}
async function page(h: Fixture, ref: string, limit_bytes = 2300) {
  const callId = 'toolu_page' + h.server.requests.length;
  const parts = [
    start(0, { type: 'tool_use', id: callId, name: 'read_tool_output', input: {} }),
    delta(0, { type: 'input_json_delta', partial_json: JSON.stringify({ ref, limit_bytes }) }),
    end(0),
  ];
  h.server.script('POST', path, reply(parts, 0, false, undefined, 'tool_use'), reply([], 0));
  const { body } = await h.send();
  return { body, call: latest(h), callId };
}
async function switchModel(h: Fixture) {
  await h.client.providers.setModelEnabled({ modelId: h.fallbackModelId, enabled: true });
  await h.client.conversations.switchModel({
    id: h.dm.id,
    modelId: h.fallbackModelId,
    providerConnectionId: h.providerConnectionId,
  });
}
async function paged(signal: AbortSignal) {
  const { h, root } = await seeded(signal);
  const first = await page(h, root.result_blob!);
  expect(first.call).toMatchObject({ status: 'done', untrusted: 1 });
  expect(first.call.result_blob).toMatch(/^blb_/);
  const nested = await page(h, first.call.step_id, 256);
  expect(nested.call).toMatchObject({ status: 'done', untrusted: 1 });
  const messages = JSON.stringify(nested.body.messages);
  expect(messages.includes(nested.callId)).toBe(true);
  expect(messages.includes('next_offset: 256')).toBe(true);
  return { h, root, first, nested };
}
it('R526 omits search pages on fallback and keeps same-model paging', async ({ signal }) => {
  const { h, first, nested } = await paged(signal);
  await h.useFallback();
  h.server.script('POST', path, reply([], 0));
  const { body } = await h.send();
  expect(body.model).toBe(fallback);
  const history = JSON.stringify(body.messages);
  expect(history.includes('New finding.')).toBe(true);
  expect(history.includes(marker)).toBe(false);
  expect(history.includes(first.callId) || history.includes(nested.callId)).toBe(false);
});
it('R526 denies foreign receipt and nested page reads by step or blob', async ({ signal }) => {
  const { h, root, first, nested } = await paged(signal);
  const full = await page(h, root.step_id, 32_000);
  expect(full.call).toMatchObject({ status: 'done', untrusted: 1, result_blob: root.result_blob });
  await h.restart();
  const local = await page(h, first.call.result_blob!, 128);
  expect(local.call).toMatchObject({ status: 'done', untrusted: 1 });
  expect(JSON.stringify(local.body.messages).includes(full.callId)).toBe(true);
  await switchModel(h);
  for (const ref of [
    root.step_id,
    root.result_blob!,
    first.call.result_blob!,
    nested.call.step_id,
    full.call.step_id,
  ]) {
    const { body, call, callId } = await page(h, ref);
    expect(body.model).toBe(fallback);
    expect(call).toMatchObject({ status: 'failed', error_code: 'tool.call_not_found' });
    const history = JSON.stringify(body.messages);
    expect(history.includes(callId)).toBe(true);
    expect(history.includes(marker)).toBe(false);
  }
});
it('R526 omits native search pages from all summary attempts', async ({ signal }) => {
  const { h } = await paged(signal);
  h.server.script('POST', path, reply([], 0));
  await h.send(false, ' pear'.repeat(4000));
  await switchModel(h);
  h.window(h.fallbackModelId);
  const before = h.server.requests.length;
  h.server.script('POST', path, ...compactionAttempts(fallback));
  const { value } = await h.client.context.compact({ conversationId: h.dm.id });
  await expect
    .poll(() =>
      h.db.prepare('select status from compactions where id=?').pluck().get(value.compactionId),
    )
    .toBe('applied');
  const summaries = h.server.requests
    .slice(before)
    .filter((r) => r.path === path)
    .map((r) => JSON.parse(r.body) as RequestBody)
    .filter((b) => !b.stream);
  expect(summaries.length).toBeGreaterThan(1);
  const text = JSON.stringify(summaries.map((b) => b.messages));
  expect(text.includes('New finding.')).toBe(true);
  expect(text.includes(marker)).toBe(false);
});
