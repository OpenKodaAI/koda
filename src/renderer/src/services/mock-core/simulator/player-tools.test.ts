import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createMockCore, fixtureId } from '..';
import type { RunScript } from './scripts';

const script: RunScript = {
  turns: [
    {
      stream: [
        { toolCall: { name: 'write_file', args: { path: 'note.md', content: 'example' } } },
        { toolCall: { name: 'ask_user', args: { title: 'Invalid', fields: [] } } },
        {
          toolCall: {
            name: 'request_decision',
            args: {
              title: 'Continue?',
              options: [
                { id: 'yes', label: 'Yes' },
                { id: 'no', label: 'No' },
              ],
            },
          },
        },
      ],
    },
    { when: { toolResultFor: 'request_decision' }, stream: [{ text: 'Ready.' }] },
  ],
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('L30 §5.2: scripted tool continuation', () => {
  it.each(['allow-once', 'deny'] as const)(
    'handles %s while paused, skips a bad call and waits for a separate answer',
    async (answer) => {
      const mock = createMockCore({ params: new URLSearchParams('live=off') });
      onTestFinished(() => mock.dispose());
      const { client, sim } = mock;
      const conversationId = fixtureId('cnv', 'dm-nova');
      const log = sim.sessions.log(conversationId);
      const { id: runId } = sim.runs.enqueue(
        log,
        { agentId: fixtureId('agt', 'nova'), script },
        { inputMessageId: null },
      );
      const read = () => client.runs.get({ id: runId });
      const events = () =>
        log.events.filter((event) => event.runId === runId).map((event) => event.type);
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await read()).state).toBe('waiting_approval');
      const [approval] = (await client.approvals.list({ state: 'pending' })).items;
      if (!approval) throw new Error('expected a file approval');
      await client.runs.pause({ runId });
      await client.approvals.answer({ approvalId: approval.id, answer });
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await read()).state).toBe('paused');
      expect(events()).not.toContain('input.requested');
      await client.runs.resume({ runId });
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await read()).state).toBe('waiting_input');
      const blocks = async () =>
        (await client.messages.list({ conversationId })).items.at(-1)?.blocks ?? [];
      const card = (await blocks()).find((block) => block.type === 'decision');
      if (!card) throw new Error('expected a decision');
      await client.toolInputs.answer({ requestId: card.id as `dec_${string}`, optionId: 'yes' });
      await vi.advanceTimersByTimeAsync(10_000);
      const run = await read();
      expect(run.state).toBe('completed');
      expect(run.steps.map(({ kind, status }) => [kind, status])).toEqual([
        ['model', 'done'],
        ['tool', answer === 'allow-once' ? 'done' : 'denied'],
        ['tool', 'failed'],
        ['tool', 'done'],
        ['model', 'done'],
      ]);
      expect(events().filter((name) => name.startsWith('input.'))).toEqual([
        'input.requested',
        'input.answered',
      ]);
      expect(events().filter((name) => name === 'tool.finished')).toHaveLength(
        answer === 'allow-once' ? 2 : 1,
      );
      expect(events().filter((name) => name === 'tool.failed')).toHaveLength(1);
      expect(await blocks()).toContainEqual({ ...card, resolvedOptionId: 'yes' });
      expect((await blocks()).at(-1)).toEqual({ type: 'text', markdown: 'Ready.' });
    },
  );
});

describe('L08 AC 12: background job lifetime', () => {
  it('archives only the conversation’s own jobs, even after clear, then expires its neighbour', async () => {
    const mock = createMockCore({ params: new URLSearchParams('live=off') });
    onTestFinished(() => mock.dispose());
    const { client, sim } = mock;
    function background(agent: string) {
      const conversationId = fixtureId('cnv', 'dm-' + agent);
      const log = sim.sessions.log(conversationId);
      const sessionId = log.sessionId;
      const toolCall = { name: 'shell', args: { command: 'echo hi', background: true } };
      sim.runs.enqueue(
        log,
        { agentId: fixtureId('agt', agent), script: { turns: [{ stream: [{ toolCall }] }] } },
        { inputMessageId: null },
      );
      const status = async () => (await client.shellJobs.list({ sessionId })).items[0]?.status;
      return { conversationId, status };
    }
    const first = background('nova');
    const second = background('sage');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await first.status()).toBe('running');
    expect(await second.status()).toBe('running');
    await client.sessions.clear({ conversationId: first.conversationId });
    await client.conversations.archive({ id: first.conversationId });
    expect.soft(await first.status()).toBe('killed');
    await vi.advanceTimersByTimeAsync(7 * 60 * 60_000);
    expect(await second.status()).toBe('running');
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(await second.status()).toBe('killed');
  });
});
