import { all } from './fixture';
import { describe, expect, it } from 'vitest';
import { decode, usage, codexModels } from './events';
import { lines } from './lines';

describe('L05 AC 1, 2 — vendor signals', () => {
  it('normalizes reasoning, streamed text, tools and plans from four wire formats', () => {
    const fixtures = {
      'claude-cli': [
        {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'thinking_delta', thinking: 'why' },
          },
        },
        {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'text_delta', text: 'yes' },
          },
        },
        {
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', id: 'c', name: 'TodoWrite', input: { todos: [] } }],
          },
        },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c' }] } },
      ],
      codex: [
        { method: 'item/reasoning/textDelta', params: { itemId: '0', delta: 'why' } },
        { method: 'item/agentMessage/delta', params: { itemId: '1', delta: 'yes' } },
        { method: 'item/started', params: { item: { id: 'c', type: 'commandExecution' } } },
        { method: 'turn/plan/updated', params: { plan: [] } },
        {
          method: 'item/completed',
          params: { item: { id: 'c', type: 'commandExecution', status: 'completed' } },
        },
      ],
      acp: [
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'why' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'yes' } },
        { sessionUpdate: 'tool_call', toolCallId: 'c', kind: 'read' },
        { sessionUpdate: 'plan', entries: [] },
        { sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed' },
      ],
      copilot: [
        { type: 'assistant.reasoning_delta', data: { deltaContent: 'why' } },
        { type: 'assistant.message_delta', data: { deltaContent: 'yes' } },
        { type: 'tool.execution_start', data: { toolCallId: 'c', toolName: 'read' } },
        { type: 'session.plan_changed', data: { items: [] } },
        { type: 'tool.execution_complete', data: { toolCallId: 'c', success: true } },
      ],
    };
    for (const kind of Object.keys(fixtures) as Array<keyof typeof fixtures>) {
      const events = fixtures[kind].flatMap((frame) => decode(kind, frame));
      expect(events.map((e) => e.type)).toEqual([
        'reasoning.delta',
        'text.delta',
        'tool.requested',
        'tool.started',
        'plan.updated',
        'tool.finished',
      ]);
      expect(events[1]).toMatchObject({ text: 'yes' });
    }
  });
  it('rejects corrupt frames and bounds fragmented UTF8 by bytes', async () => {
    const bytes = Buffer.from('aé\nb\n');
    async function* chunks() {
      yield bytes.subarray(0, 2);
      yield bytes.subarray(2);
    }
    expect(await all(lines(chunks(), 3))).toEqual(['aé', 'b']);
    await expect(all(lines(chunks(), 2))).rejects.toMatchObject({ code: 'runtime.protocol_error' });
    expect(() =>
      decode('codex', { method: 'item/agentMessage/delta', params: { delta: 2 } }),
    ).toThrow();
  });
  it('L05 AC 14 — preserves only efforts reported in model/list', () => {
    expect(
      codexModels({
        data: [
          {
            model: 'x',
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
            defaultReasoningEffort: 'low',
          },
        ],
      }),
    ).toEqual([{ slug: 'x', efforts: ['low', 'high'], defaultEffort: 'low' }]);
    const offered = ['max', 'ultra', 'persistent'].map((reasoningEffort) => ({ reasoningEffort }));
    const entry = { model: 'y', supportedReasoningEfforts: offered };
    expect(codexModels({ data: [{ ...entry, defaultReasoningEffort: 'persistent' }] })).toEqual([
      { slug: 'y', efforts: ['max', 'ultra'], defaultEffort: null },
    ]);
  });
  it('L05 AC 15 — separates model costs, sequences and cumulative thread counts', () => {
    expect(
      usage(
        'claude-cli',
        {
          modelUsage: {
            a: { inputTokens: 3, costUSD: 0.01 },
            b: { outputTokens: 4, costUSD: 0.02 },
          },
        },
        'x',
        0,
      ),
    ).toMatchObject([
      {
        modelSlug: 'a',
        costMicro: 10000,
        reportKind: 'per-turn',
        reportSeq: 0,
        usage: { inputTokens: 3 },
      },
      {
        modelSlug: 'b',
        costMicro: 20000,
        reportKind: 'per-turn',
        reportSeq: 1,
        usage: { outputTokens: 4 },
      },
    ]);
    expect(
      usage(
        'codex',
        { threadId: 'T', tokenUsage: { total: { inputTokens: 12, cachedInputTokens: 4 } } },
        'x',
        4,
      ),
    ).toMatchObject([
      {
        threadRef: 'T',
        reportKind: 'cumulative',
        reportSeq: 4,
        usage: { inputTokens: 8, cacheReadTokens: 4 },
      },
    ]);
  });
});
