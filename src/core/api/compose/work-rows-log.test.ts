import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { foldWork } from '@koda/contracts/work-rows';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { sessionCores } from './m9-session-fixture';
import { ended } from './m9-tools-fixture';
import { call, isWork, last, log, text, tool, worker } from './work-rows-fixture';

/** What the rows of a reply (L08 §9.1) do to a copy, to the model's context and to the log. */
const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

describe('a copy', () => {
  it('L08 AC 17: a fork keeps the rows of a group that is over', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t);
    await ended(t, await w.start([tool('list_dir', { path: '.' }), tool('no_such_tool'), last]));
    const [reply] = await w.replies();
    const { value: fork } = await t.client.conversations.fork({ fromMessageId: reply?.id ?? '' });
    const copy = await t.client.messages.list({ conversationId: fork.id, limit: 50 });
    const [group] = copy.items.flatMap(({ blocks }) => blocks).filter(isWork);
    const [original] = (reply?.blocks ?? []).filter(isWork);
    expect(group?.calls).toHaveLength(2);
    expect(group).toEqual(original);
  });
});

describe('what stays as it was', () => {
  it('L08 AC 17: the next request repeats every byte of the one before it', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t);
    writeFileSync(join(w.outputDir, 'a.md'), 'one\n');
    const first = await w.start([
      { stream: [text('I look.'), call('list_dir', { path: '.' })] },
      { stream: [{ reasoning: 'hm' }, call('read_file', { path: 'a.md' })] },
      { stream: [text('Now I write.'), call('write_file', { path: 'b.md', content: 'x' })] },
      last,
      last,
    ]);
    await ended(t, first);
    await ended(t, await w.start(undefined, 'and now'));
    const requests = (await w.requests()) as { prompt: unknown[] }[];
    const before = requests.at(-2)?.prompt ?? [];
    const next = requests.at(-1)?.prompt ?? [];
    expect(before.length).toBeGreaterThan(6);
    expect(JSON.stringify(next.slice(0, before.length))).toBe(JSON.stringify(before));
    // Nothing of a row is in what the model gets.
    expect(JSON.stringify(next)).not.toContain('tool.label');
  });

  it('L08 AC 17: a group of 200 calls stays small in the log, and a rebuild gives the same block', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t);
    await t.client.agents.update({
      id: w.agent.id,
      rev: (await t.client.agents.get({ id: w.agent.id })).rev,
      patch: { limits: { maxSteps: 500 } },
    });
    const many = Array.from({ length: 25 }, (_, n) => ({
      stream: Array.from({ length: 8 }, (_unused, m) =>
        call('search_files', { pattern: `folder-${String(n)}/part-${String(m)}/*.md` }),
      ),
    }));
    // 200 calls take more than 15 s on a slow computer.
    await ended(t, await w.start([...many, last]), { timeout: 50_000 });
    const [reply] = await w.replies();
    const [group] = reply?.blocks ?? [];
    expect(group?.type === 'work' && group.calls.length).toBe(200);
    const rows = log(t, w.conversationId).filter(
      ({ type, payload }) =>
        type === 'message.work_updated' ||
        (type === 'message.block_closed' && payload.includes('"work"')),
    );
    const size = rows.reduce((sum, { payload }) => sum + payload.length, 0);
    expect(size).toBeLessThan(250_000);

    // What a reader of the stream folds, and what the log gives again.
    const live: MessageBlockEntity[] = [];
    for (const { type, payload } of log(t, w.conversationId).filter(
      ({ message_id: id }) => id === reply?.id,
    )) {
      const p = JSON.parse(payload) as { index: number; block: MessageBlockEntity };
      const at = live[p.index];
      if (type === 'message.block_closed') live[p.index] = p.block;
      if (type === 'message.work_updated' && at) live[p.index] = foldWork(at, p as never);
    }
    expect(live).toEqual(reply?.blocks);
    await t.client.sessions.rebuildProjection({});
    expect((await w.replies())[0]?.blocks).toEqual(reply?.blocks);
  }, 60_000);
});
