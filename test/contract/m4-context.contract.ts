import { join } from 'node:path';
import Database from 'better-sqlite3';
import * as z from 'zod';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { OLLAMA_SHOW } from '../fake-provider-http';
import { LEGS, REAL_CORE_LEG, type ContractBackend } from './transport';
import { connectFakeCloud } from './fake-cloud';
import { agentForm } from './real-core';
import { headlessScenario } from './headless-scenario';
import { connectFakeModel, SEED_RUN } from './seed';
import { preparePolicyVault } from './m3-policy';

const summaryInstruction = 'Summarize the conversation in Markdown.';
const summary = [
  'Goal',
  'Decisions and constraints',
  'Work done',
  'Current state',
  'Open items',
  'Identifiers',
]
  .map((h) => '## ' + h + '\nOrchard summary')
  .join('\n');
const summaryTurn = {
  when: { systemIncludes: summaryInstruction },
  stream: [{ text: summary }],
  usage: { input: 12, output: 4 },
};
const limit = 32_000;
async function open(backend: Pick<ContractBackend, 'client' | 'provider'>) {
  const { client } = backend;
  await preparePolicyVault(client);
  await client.providers.setModelOverride({
    catalogueKey: 'anthropic/claude-haiku-5-5',
    patch: {
      contextWindow: limit,
      maxInput: limit,
      maxOutput: 2048,
      contextEditing: false,
      nativeCompaction: null,
      tokenCountEndpoint: false,
    },
  });
  const model = await connectFakeCloud(backend, 'anthropic');
  const { value: agent } = await client.agents.create({ form: agentForm(model, 'ask') });
  const {
    value: { id: conversationId },
  } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  const key = { conversationId };
  const history = async (c: KodaClient = client) =>
    (await c.messages.list(key)).items
      .filter((m) => !m.notice)
      .map(({ id, author, blocks }) => ({ id, author, blocks }));
  const compacted = async (c: KodaClient = client) => (await c.context.compactions(key)).items;
  async function send(text: string) {
    const {
      value: { runId },
    } = await client.sessions.send({ ...key, text, delivery: 'queue', uploadIds: [] });
    await expect
      .poll(async () => (await client.runs.get({ id: runId })).state, { timeout: 15_000 })
      .toBe('completed');
  }
  const script = (...turns: unknown[]) =>
    client.test.fakeModel.load({
      connectionId: model.providerId,
      script: { turns: [...Array.from({ length: 8 }, () => summaryTurn), ...turns] },
    });
  return { model, key, send, compacted, history, script };
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`Session context over ${leg.name}`, () => {
    it('L07 checks manual compaction, inspection and transcript preservation with L25 snippet offsets', async () => {
      const b = await leg.factory('empty');
      onTestFinished(() => b.close());
      const { client } = b;
      const { key, send, script, compacted, history } = await open(b);
      const commands = await client.chat.slashCommands(key);
      expect(commands.map((command) => command.name)).toEqual(
        expect.arrayContaining(['/compact', '/remember']),
      );
      await expect(client.context.compact(key)).rejects.toMatchObject({
        code: 'context.nothing_to_compact',
      });
      await expect(
        client.context.summary({ compactionId: 'cmp_' + SEED_RUN }),
      ).rejects.toMatchObject({ code: 'context.no_summary' });
      const wordsPerSide = 1800;
      await script(
        ...Array.from({ length: 3 }, (_, index) => ({
          stream: [{ text: 'Recorded.' }],
          usage: { input: 2 * wordsPerSide * (index + 1), output: 2 },
        })),
      );
      const q = 'orchardneedle';
      for (let i = 0; i < 3; i++)
        await send(
          'Turn ' +
            i +
            ' apple'.repeat(wordsPerSide) +
            (i === 1 ? ' 𝄞 ' + q : '') +
            ' pear'.repeat(wordsPerSide),
        );
      const hits = (await client.search.query({ q, scope: 'messages' })).groups.flatMap(
        (g) => g.items,
      );
      const hit = hits.find((h) => h.entityId === key.conversationId);
      const excerpt = hit?.snippet;
      expect(excerpt).toContain(q);
      expect([...(excerpt ?? '')].length).toBeLessThanOrEqual(120);
      expect(hit?.snippetRanges?.map(([a, b]) => excerpt?.slice(a, b))).toContain(q);
      expect(await client.context.inspect(key)).not.toHaveLength(0);
      expect((await client.context.usage(key)).limitTokens).toBe(limit);
      expect(await compacted()).toHaveLength(0);
      const before = await history();
      const {
        value: { compactionId },
      } = await client.context.compact(key);
      await expect
        .poll(async () => (await compacted()).find((item) => item.id === compactionId)?.status, {
          timeout: 15_000,
        })
        .toBe('applied');
      const report = await client.context.summary({ compactionId });
      expect(report.markdown.length).toBeGreaterThan(0);
      expect(report.coversTo).toBeGreaterThanOrEqual(report.coversFrom);
      expect(await history()).toEqual(before);
    }, 45_000);
  });
}

// Only inspect the two public identifiers needed to detect a dangling result or request.
function checkPair(prompt: unknown) {
  const part = z.object({
    type: z.string(),
    toolCallId: z.string().optional(),
    toolName: z.string().optional(),
  });
  const messages = z
    .array(z.object({ content: z.union([z.string(), z.array(part)]) }))
    .parse(prompt);
  const pair = messages.flatMap(({ content }) =>
    typeof content === 'string' ? [] : content.filter((p) => p.toolName === 'list_dir'),
  );
  expect(pair.map((p) => p.type)).toEqual(['tool-call', 'tool-result']);
  expect(pair[0]?.toolCallId).toBeTruthy();
  expect(pair[1]?.toolCallId).toBe(pair[0]?.toolCallId);
}

function charges(dataDir: string) {
  const db = new Database(join(dataDir, 'koda.db'), { readonly: true, fileMustExist: true });
  try {
    return db
      .prepare(
        "select model_id,status,billed_micro from usage_events where purpose='compaction' order by rowid",
      )
      .all();
  } finally {
    db.close();
  }
}

it.skipIf(!REAL_CORE_LEG)(
  'L28 S7, L07 AC 8: bill every summary once across an automatic boundary, a smaller window and restart',
  async () => {
    const scenario = await headlessScenario();
    onTestFinished(() => scenario.close());
    const { provider, dirs } = scenario;
    const core = await scenario.start();
    const { client } = core;
    const { model, key, send, script, compacted, history } = await open({ client, provider });
    await client.conversations.update({ id: key.conversationId, autoCompact: 0.5 });
    await send('Start the orchard inventory.');
    expect(
      provider.requests.filter(
        (r) => r.method === 'POST' && r.path.split('?')[0] === '/v1/messages',
      ),
    ).toHaveLength(1);
    expect((await client.usage.today({})).billedMicro).toBe(17);
    const done = { stream: [{ text: 'Recorded.' }], usage: { input: 10000, output: 2 } };
    // Repeating a flat usage value trains the estimator to shrink as history grows.
    const batchTokens = 3000;
    const batches = Array.from({ length: 12 }, (_, index) => ({
      ...done,
      usage: { ...done.usage, input: done.usage.input + index * batchTokens },
    }));
    await script(...batches);
    let prior = await history();
    for (let i = 0; i < batches.length && (await compacted()).length === 0; i++) {
      prior = await history();
      await send('Batch ' + i + ' apple'.repeat(batchTokens));
    }
    const [first] = await compacted();
    expect(first).toMatchObject({ trigger: 'auto', strategy: 'summary', status: 'applied' });
    expect(first!.tokensBefore).toBeGreaterThanOrEqual(limit / 2);
    expect(first!.tokensAfter).toBeLessThan(first!.tokensBefore);
    expect((await history()).slice(0, prior.length)).toEqual(prior);
    expect((await client.context.summary({ compactionId: first!.id })).markdown).toContain(
      'Orchard summary',
    );
    const calls = async () =>
      (await client.test.fakeModel.calls({ connectionId: model.providerId })).calls;
    const count = async () =>
      (await calls()).filter((call) => JSON.stringify(call['prompt']).includes(summaryInstruction))
        .length;
    const autoCalls = await count();
    expect(autoCalls).toBeGreaterThan(0);
    expect(charges(dirs.dataDir)).toHaveLength(autoCalls);
    await script(
      {
        stream: [{ toolCall: { name: 'list_dir', args: { path: '.' } } }],
        usage: { input: 6000, output: 2 },
      },
      done,
    );
    await send('Check the working directory.');
    checkPair((await calls()).at(-1)?.['prompt']);
    const previous = await history();
    const show = {
      status: 200,
      json: {
        ...OLLAMA_SHOW,
        model_info: { ...OLLAMA_SHOW.model_info, 'llama.context_length': 12000 },
      },
    };
    provider.script('POST', '/api/show', show, show, show);
    const next = await connectFakeModel(client, provider.url);
    const {
      value: { conversation },
    } = await client.conversations.switchModel({
      id: key.conversationId,
      modelId: next.modelId,
      providerConnectionId: next.providerId,
    });
    expect(conversation.modelId).toBe(next.modelId);
    const rows = await compacted();
    expect(rows[0]).toMatchObject({
      trigger: 'window_change',
      strategy: 'summary',
      status: 'applied',
    });
    expect(await history()).toEqual(previous);
    const n = await count();
    expect(n).toBeGreaterThan(0);
    const ledger = charges(dirs.dataDir);
    expect(ledger).toEqual(
      Array.from({ length: autoCalls + n }, () => ({
        model_id: model.modelId,
        status: 'ok',
        billed_micro: 52,
      })),
    );
    await core.stop();
    const restarted = await scenario.start();
    expect(await history(restarted.client)).toEqual(previous);
    expect(await compacted(restarted.client)).toEqual(rows);
    expect(charges(dirs.dataDir)).toEqual(ledger);
  },
  60_000,
);
