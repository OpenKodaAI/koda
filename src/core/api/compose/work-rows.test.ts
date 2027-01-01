import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, sessionCores } from './m9-session-fixture';
import { ended } from './m9-tools-fixture';
import { call, isWork, last, log, outline, text, tool, worker } from './work-rows-fixture';

/** The rows of a run's steps in its reply (L08 §9.1, L06 §5.11), written by the real parts. */
const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

describe('the groups of a reply', () => {
  it('L08 AC 17: three tools of one run are three rows of one group, from the start of each', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t);
    writeFileSync(join(w.outputDir, 'a.md'), 'one\n');
    const runId = await w.start([
      tool('read_file', { path: 'a.md' }),
      // The row says where the file is in the folder of the agent.
      tool('write_file', { path: join(w.outputDir, 'b.md'), content: 'two\nthree\n' }),
      tool('memory_search', { query: 'notes' }),
      last,
    ]);
    expect(await ended(t, runId)).toBe('completed');
    const blocks = await w.blocks();
    expect(blocks).toMatchObject([
      {
        type: 'work',
        status: 'done',
        calls: [
          { kind: 'read', labelKey: 'tool.label.read', target: 'a.md', status: 'done' },
          { kind: 'create', labelKey: 'tool.label.created', target: 'b.md', added: 2 },
          { kind: 'search', labelKey: 'tool.label.searched', status: 'done' },
        ],
      },
      { type: 'text', markdown: 'Done.' },
    ]);
    // Each row was there while its call ran: two changes for each, and one that closes the group.
    const changes = log(t, w.conversationId).filter(({ type }) => type === 'message.work_updated');
    const states = changes.map(({ payload }) => {
      const change = JSON.parse(payload) as { call?: { status: string }; status: string };
      return change.call?.status ?? change.status;
    });
    expect(states).toEqual(['done', 'running', 'done', 'running', 'done', 'done']);
  });

  it('L08 AC 17: text between two tools makes two groups, and so does a tool with a block of its own', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t);
    const list = tool('list_dir', { path: '.' });
    const plan = { title: 'Plan', steps: [{ label: 'Look', status: 'active' }] };
    const runId = await w.start([
      { stream: [text('First.'), call('list_dir', { path: '.' })] },
      list,
      { stream: [text('Again.'), call('list_dir', { path: '.', depth: 1 })] },
      tool('update_plan', plan),
      tool('memory_search', { query: 'notes' }),
      last,
    ]);
    expect(await ended(t, runId)).toBe('completed');
    const blocks = await w.blocks();
    expect(outline(blocks)).toEqual([
      'text',
      ['read:done', 'read:done'],
      'text',
      ['read:done'],
      'plan',
      ['search:done'],
      'text',
    ]);
    expect(blocks.filter(isWork).map(({ status }) => status)).toEqual(['done', 'done', 'done']);
  });

  it('L08 AC 17: a failing tool is a failed row with its code', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t);
    const runId = await w.start([
      tool('read_file', { path: 'missing.md' }),
      tool('no_such_tool'),
      last,
    ]);
    await ended(t, runId);
    const [group] = (await w.blocks()).filter(isWork);
    const stored = t.core.db.conn
      .prepare('SELECT error_code FROM tool_calls ORDER BY rowid')
      .pluck()
      .all();
    expect(group?.calls.map(({ status, output }) => [status, output])).toEqual([
      ['failed', stored[0]],
      ['failed', 'tool.not_found'],
    ]);
  });

  it('L08 AC 17: a call that waits for an answer runs, and a denied one failed', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t, 'ask');
    const runId = await w.start([tool('write_file', { path: 'a.md', content: 'x' }), last]);
    await w.waits(runId);
    const waiting = await w.blocks();
    expect(outline(waiting)).toEqual([['edit:running'], 'decision']);
    expect(waiting[0]).toMatchObject({ status: 'running' });
    const { id } = await t.question();
    await t.client.approvals.answer({ approvalId: id, answer: 'deny' });
    await ended(t, runId);
    const blocks = await w.blocks();
    expect(outline(blocks)).toEqual([['edit:failed'], 'decision', 'text']);
    expect(blocks[0]).toMatchObject({
      status: 'done',
      calls: [{ output: expect.stringMatching(/^(?:approval|guardrail)\.denied$/) as string }],
    });
  });

  it('L08 AC 17: a stop closes the row of the call and its group', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t, 'ask');
    const runId = await w.start([
      tool('list_dir', { path: '.' }),
      tool('write_file', { path: 'a.md', content: 'x' }),
      last,
    ]);
    await w.waits(runId);
    await t.client.runs.stop({ runId });
    expect(await ended(t, runId)).toBe('cancelled');
    await vi.waitFor(async () => {
      const blocks = await w.blocks();
      expect(outline(blocks)).toEqual([['read:done', 'edit:failed'], 'decision']);
      expect(blocks[0]).toMatchObject({ status: 'done' });
    }, POLL);
  });
});

describe('a Core that ends in the middle', () => {
  it('L08 AC 17: after a restart no row says that it runs, and the text of the next run is its own', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t, 'full-access');
    const runId = await w.start([
      tool('list_dir', { path: '.' }),
      { stream: [{ reasoning: 'I look' }, { text: 'late', delayMs: 600_000 }] },
    ]);
    await vi.waitFor(async () => {
      expect(outline(await w.blocks())).toEqual([['read:done', 'think:running']]);
    }, POLL);
    t.crash();
    const again = await sessionCore({
      screen: false,
      dataDir: t.dataDir,
      clockStart: t.clock.now() + 60_000,
    });
    const { items } = await again.client.messages.list({
      conversationId: w.conversationId,
      limit: 50,
    });
    const reply = items.find(({ author }) => author.kind === 'agent');
    expect(reply?.status).toBe('stopped');
    expect(outline(reply?.blocks ?? [])).toEqual([['read:done', 'think:failed']]);
    expect(reply?.blocks).toMatchObject([{ status: 'done' }]);
    expect(again.status(runId)?.status).not.toBe('running');
  });

  it('L08 AC 17: a call that waits over a restart goes on in its own row', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t, 'ask');
    const runId = await w.start([tool('write_file', { path: 'a.md', content: 'x' }), last]);
    await w.waits(runId);
    t.crash();
    const again = await sessionCore({
      screen: false,
      dataDir: t.dataDir,
      clockStart: t.clock.now() + 60_000,
    });
    await again.client.vault.unlock({ passphrase: t.passphrase });
    const blocks = async () =>
      (
        await again.client.messages.list({ conversationId: w.conversationId, limit: 50 })
      ).items.flatMap(({ author, blocks: all }) => (author.kind === 'agent' ? all : []));
    expect(outline(await blocks())).toEqual([['edit:running'], 'decision']);
    const { id } = await again.question();
    await again.client.approvals.answer({ approvalId: id, answer: 'allow-once' });
    await again.drive(
      vi.waitFor(async () => {
        expect((await blocks())[0]).toMatchObject({
          status: 'done',
          calls: [{ kind: 'create', status: 'done', added: 1 }],
        });
      }, POLL),
    );
    expect(again.status(runId)?.status).not.toBe('waiting_approval');
  });
});

describe('reasoning', () => {
  it('L08 AC 17: the reasoning of a step is a row of its group with the start of its text', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t);
    const thought = 'The folder may hold the notes. '.repeat(10);
    const runId = await w.start([
      { stream: [{ reasoning: thought }, call('list_dir', { path: '.' })] },
      { stream: [{ reasoning: 'Now I know.' }, text('Done.')] },
    ]);
    await ended(t, runId);
    expect(await w.blocks()).toMatchObject([
      {
        type: 'work',
        status: 'done',
        calls: [
          {
            kind: 'think',
            labelKey: 'tool.label.thought',
            status: 'done',
            target: thought.slice(0, 80).trim(),
            output: thought.trim(),
          },
          { kind: 'read', status: 'done' },
          { kind: 'think', target: 'Now I know.', status: 'done' },
        ],
      },
      { type: 'text' },
    ]);
  });

  it('L08 AC 17: a model step that is tried again takes its thought back', async () => {
    const t = await sessionCore({ screen: false });
    const w = await worker(t);
    const runId = await w.start([
      tool('list_dir', { path: '.' }),
      { stream: [{ abortAfterChunks: 1 }, { reasoning: 'lost' }, text('lost')] },
      { stream: [{ reasoning: 'kept' }, text('Done.')] },
    ]);
    expect(await ended(t, runId)).toBe('completed');
    const blocks = await w.blocks();
    expect(outline(blocks)).toEqual([['read:done', 'think:done'], 'text']);
    expect(JSON.stringify(blocks)).not.toContain('lost');
  });
});
