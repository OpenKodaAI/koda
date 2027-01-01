import { afterAll, onTestFinished, beforeAll, describe, expect, it, vi } from 'vitest';
import { setImmediate as tick } from 'node:timers/promises';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { FakeLanguageModel } from '../../../../test/fake-model';
import { openChatTest } from '../testing';
import * as network from './provider-net';

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

const open = (turns: object[]) => openChatTest(server.url, turns, onTestFinished);

const response = { stream: [{ text: 'complete' }], usage: { input: 20, output: 3 } };

const dropped = {
  stream: [{ abortAfterChunks: 3 }, { text: 'partial '.repeat(2_500), chunkSize: 6_000 }],
};

describe('native chat recovery after a broken stream', () => {
  it.each(['reported', 'omit'])(
    'L04 AC 42: discard three chunks with a notice and link both attempts to their own usage (retry %s)',
    async (usage) => {
      const h = await open([dropped, usage === 'omit' ? { ...response, usage } : response]);
      const run = await h.send();
      await expect.poll(() => h.ledger(run).length).toBe(1);
      h.clock.advance(1_000);
      await tick();
      expect(h.row(run)).toMatchObject({ status: 'completed' });
      const reply = h.db
        .prepare("select text, blocks from messages where run_id = ? and author_kind = 'agent'")
        .get(run);
      expect(reply).toEqual({
        text: 'complete',
        blocks: JSON.stringify(
          response.stream.map(({ text }) => ({ type: 'text', markdown: text })),
        ),
      });
      const notices = h.db
        .prepare(
          "select json_extract(notice, '$.key') from messages where run_id = ? and author_kind = 'system'",
        )
        .pluck()
        .all(run);
      expect(notices).toEqual(['run.notice.model_effort_adjusted', 'run.notice.model_retry']);
      const attempts = h.ledger(run) as {
        id: string;
        step_id: string;
        idempotency_key: string;
        input_tokens: number;
        output_tokens: number;
      }[];
      expect(attempts).toHaveLength(2);
      expect(attempts.map((a) => a.idempotency_key.split(':')[2])).toEqual(['0', '1']);
      expect(attempts[0]).toMatchObject({
        status: 'aborted',
        error_code: 'provider.unreachable',
        estimated: 1,
        estimate_reason: 'aborted',
      });
      expect(attempts[0]?.input_tokens).toBeGreaterThan(0);
      expect(attempts[0]?.output_tokens).toBeGreaterThan(1_000);
      const counts =
        usage === 'omit'
          ? {
              estimated: 1,
              estimate_reason: 'no-usage',
              input_tokens: attempts[0]?.input_tokens,
              output_tokens: 1,
            }
          : { estimated: 0, estimate_reason: null, input_tokens: 20, output_tokens: 3 };
      expect(attempts[1]).toMatchObject({
        step_id: attempts[0]?.step_id,
        status: 'ok',
        error_code: null,
        ...counts,
      });
      expect(attempts[0]?.id).not.toBe(attempts[1]?.id);
      expect(
        h.db
          .prepare(
            "select step_id, json_extract(payload, '$.usageEventId') as id from session_events where run_id = ? and type = 'usage.recorded' order by seq",
          )
          .all(run),
      ).toEqual(attempts.map(({ step_id, id }) => ({ step_id, id })));
      expect(
        h.db
          .prepare("select id, usage_event_id from steps where run_id = ? and kind = 'model'")
          .all(run),
      ).toEqual([{ id: attempts[0]?.step_id, usage_event_id: attempts[1]?.id }]);
    },
  );

  it('L04 AC 42: failed attempts cannot dispatch tools and the final estimate excludes discarded output', async () => {
    const h = await open([
      { stream: [{ toolCall: { name: 'ask_user', args: {} } }, ...dropped.stream] },
      { stream: [{ abortAfterChunks: 1 }, { text: 'short' }] },
    ]);
    await h.client.settings.set({ key: 'providers.maxRetries', value: 1 });
    const run = await h.send();
    await expect.poll(() => h.ledger(run).length).toBe(1);
    h.clock.advance(1_000);
    await tick();
    expect(h.ledger(run)).toHaveLength(2);
    expect(h.ledger(run)[1]).toMatchObject({ estimated: 1, output_tokens: 1 });
    expect(h.db.prepare('select count(*) from tool_calls where run_id = ?').pluck().get(run)).toBe(
      0,
    );
    expect(h.row(run)).toMatchObject({ status: 'held', hold_reason: 'offline' });
  });
});

it('L04 §7: a generated title URL never reaches fetch and the completed run keeps its fallback title', async () => {
  const build = vi.spyOn(network, 'buildProviderNet');
  onTestFinished(() => build.mockRestore());
  const h = await open([response]);
  const scripted = build.mock.results[0]?.value?.scripted;
  if (!scripted) throw new Error('Missing scripted model registry');
  // The RPC script language accepts text and tool calls only. Supply a file at the model boundary.
  const fake = new FakeLanguageModel({ turns: [response, response] });
  const generate = fake.doGenerate;
  fake.doGenerate = async (call) => {
    const result = await generate(call);
    const url = new URL('https://example.invalid/title.png');
    result.content.push({ type: 'file', mediaType: 'image/png', data: { type: 'url', url } });
    return result;
  };
  const model = vi.spyOn(scripted, 'model').mockReturnValue(fake);
  onTestFinished(() => model.mockRestore());
  // Only channels get an automatic title. This fixture owns a single conversation.
  h.write((tx) =>
    tx.conn
      .prepare(
        "update conversations set kind = 'channel', title_source = 'derived' where kind = 'dm'",
      )
      .run(),
  );
  const download = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('unexpected download'));
  onTestFinished(() => download.mockRestore());
  const run = await h.send();
  const title = h.db
    .prepare(
      "select title from conversations where id = (select conversation_id from runs where id = ?) and title_source = 'auto'",
    )
    .pluck();
  await expect.poll(() => title.get(run)).toBe('hello');
  expect(download).not.toHaveBeenCalled();
  expect(h.row(run)).toMatchObject({ status: 'completed' });
  expect(
    h.db
      .prepare(
        "select status, error_code, estimated from usage_events where purpose = 'title' and run_id = ?",
      )
      .all(run),
  ).toEqual([{ status: 'error', error_code: 'provider.invalid_url', estimated: 1 }]);
});
