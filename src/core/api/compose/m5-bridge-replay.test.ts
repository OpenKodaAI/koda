import { expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { openFrameChat } from './m5-bridge-testing';

it('L15 AC 17 / L08 AC 18: a second completed run’s frame approval preserves the first binding', async ({
  signal,
}) => {
  const server = await startFakeProviderServer([...defaultRoutes]);
  onTestFinished(() => server.close());
  const t = await openFrameChat(server.url);
  const first = await t.send({ untilTerminal: signal });
  expect(first()).toBe('completed');
  await t.client.test.fakeModel.load({
    connectionId: t.primary.providerId,
    script: {
      turns: [
        { stream: [{ toolCall: { name: 'mcp__widget__read', args: {} } }] },
        { stream: [{ text: 'done' }] },
      ],
    },
  });
  const second = await t.send({ untilTerminal: signal });
  expect(second()).toBe('completed');
  expect(t.execute).toHaveBeenCalledTimes(2);
  t.execute.mockResolvedValue({ text: 'saved' });
  const pending = () =>
    t.db
      .prepare("select id from approvals where state='pending' and kind='tool' order by rowid")
      .pluck()
      .all() as string[];
  const one = t.invoke().catch((error: unknown) => error);
  await expect.poll(pending).toHaveLength(1);
  const two = t.invoke('b', 1).catch((error: unknown) => error);
  await expect.poll(pending).toHaveLength(2);
  const [a, b] = pending();
  await t.client.approvals.answer({ approvalId: a ?? '', answer: 'allow-once' });
  await t.client.approvals.answer({ approvalId: b ?? '', answer: 'deny' });
  expect(await one).toMatchObject({
    value: { content: [{ type: 'text', text: expect.stringContaining('saved') }] },
  });
  expect(await two).toBeInstanceOf(Error);
  expect(t.execute).toHaveBeenCalledTimes(3);
  expect(t.execute.mock.calls[2]?.[2].runId).toBe(t.execute.mock.calls[0]?.[2].runId);
  expect([first(), second()]).toEqual(['completed', 'completed']);
  expect(t.db.prepare('select step_id from tool_call_sealed_args').all()).toEqual([]);
});
