import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Id } from '@koda/contracts/ids';
import { contract } from '@koda/contracts/rpc';
import { migratedTestDb } from '../../db/testing';
import { createCheckpointStore } from '../checkpoints/store';
import { messageSearchSource } from '../messages/search-source';
import { createSessionsService } from '../runs/service';
import { MODEL_A, MODEL_B, PRV_A, engineHarness, type EngineHarness } from '../runs/testing';

let h: EngineHarness;
let agentId: string;
let conversationId: Id<'cnv'>;
let service: ReturnType<typeof createSessionsService>;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  ({ agentId, conversationId } = h.addAgent('Ada', { taskLimit: 8 }));
  service = createSessionsService(h.core, (id) => h.conversations.get(id));
});
afterEach(() => h.close());

function reply(text: string, cnv = conversationId) {
  const sent = h.send(cnv, `ask: ${text}`);
  const messageId = h.core.writer.startAgentMessage(sent.runId, agentId);
  h.core.writer.delta(messageId, 'text', text);
  h.core.writer.complete(messageId, 'complete');
  h.core.transitions.apply(sent.runId, 'final', 'system');
  return { ...sent, agentMessageId: messageId };
}

const texts = (cnv: string) =>
  service.messagesList({ conversationId: cnv, limit: 100 }).items.map((m) => {
    const block = m.blocks[0];
    return block?.type === 'text' ? block.markdown : (m.notice?.kind ?? '');
  });

it('L05 AC 32: one active full-access marker reaches both session and sidebar and disappears on a cap or clear', () => {
  reply('first');
  const sessions = () => service.sessionsList(conversationId);
  const id = sessions()[0]?.id;
  const page = service.messagesList({ conversationId, limit: 100 });
  expect(page.items.length).toBeGreaterThan(0);
  expect(page.items.every((message) => message.sessionId === id)).toBe(true);
  const visible = () =>
    h.conversations.list({ limit: 10 }, 'local-desktop').items.find((c) => c.id === conversationId)
      ?.notEnforced ?? [];
  expect(visible()).toEqual([]);
  h.db.write(({ conn }) => {
    conn
      .prepare(
        `insert into runtime_sessions(session_id,agent_id,runtime,cwd,permission_mode,guarantee_level,unenforced_json,created_at,updated_at)
    values(?,?,'acp','/project','full-access','minimal',?,0,0)`,
      )
      .run(
        id,
        agentId,
        JSON.stringify([
          { key: 'redaction', letter: 'A' },
          { key: 'scope', letter: 'N' },
        ]),
      );
  });
  const expected = ['scope', 'redaction'];
  expect(visible()).toEqual(expected);
  expect(h.conversations.get(conversationId)?.notEnforced).toEqual(expected);
  expect(sessions()[0]?.notEnforced).toEqual(expected);
  const mode = (value: string) =>
    h.db.write(({ conn }) => {
      conn
        .prepare('update runtime_sessions set permission_mode=? where session_id=?')
        .run(value, id);
    });
  mode('plan');
  expect(visible()).toEqual([]);
  expect(sessions()[0]?.notEnforced).toEqual([]);
  mode('full-access');
  expect(visible()).toEqual(expected);
  service.clear(conversationId, 'local-desktop');
  expect(sessions().map((s) => s.notEnforced)).toEqual([[], []]);
  expect(visible()).toEqual([]);
});
describe('fork (L06 §5.6)', () => {
  it('L06 AC 23: the fork ends at the fork point and survives purging the source', async () => {
    const first = reply('one');
    reply('two');
    const forked = (await service.fork({ fromMessageId: first.agentMessageId }, 'local-desktop'))
      .value;
    expect(forked).toMatchObject({
      origin: 'fork',
      parentConversationId: conversationId,
      title: 'Ada (fork)',
    });
    expect(texts(forked.id)).toEqual(['ask: one', 'one', 'run']);
    const copied = service.messagesList({ conversationId: forked.id, limit: 10 }).items;
    expect(copied[0]?.id).not.toBe(first.messageId);
    h.db.write((tx) =>
      tx.conn.prepare('delete from conversations where id = ?').run(conversationId),
    );
    expect(texts(forked.id)).toEqual(['ask: one', 'one', 'run']);
    const next = h.send(forked.id, 'continue');
    expect(h.run(next.runId)).toMatchObject({ status: 'running', conversation_id: forked.id });
  });

  it('L06 AC 71: forking while a run is running succeeds; notices are their own message.created and rebuild byte for byte', async () => {
    const done = reply('base');
    h.send(conversationId, 'still running');
    const forked = (await service.fork({ fromMessageId: done.agentMessageId }, 'local-desktop'))
      .value;
    expect(forked.id).toMatch(/^cnv_/);
    service.switchModel(
      { id: conversationId, modelId: MODEL_B, providerConnectionId: PRV_A },
      'local-desktop',
    );
    const notices = h.db.conn
      .prepare(
        "select count(*) from session_events where type = 'message.created' and json_extract(payload, '$.notice') is not null",
      )
      .pluck()
      .get();
    expect(notices).toBe(2);
    const before = h.db.conn
      .prepare('select id, blocks, notice, text, status from messages order by id')
      .all();
    service.rebuildProjection(undefined);
    expect(
      h.db.conn.prepare('select id, blocks, notice, text, status from messages order by id').all(),
    ).toEqual(before);
  });

  it('R5504: a replay counts the unread messages of a conversation once, whatever its length', () => {
    for (const text of ['one', 'two', 'three', 'four']) reply(text);
    const row = () =>
      h.db.conn.prepare('select * from conversations where id = ?').get(conversationId);
    const before = row();
    const counts: string[] = [];
    h.db.observe({
      elapsed: () => 0,
      statement: (sql) => {
        if (/select count\(\*\) from messages/.test(sql)) counts.push(sql);
      },
      transaction: () => {},
    });
    service.rebuildProjection(undefined);
    h.db.observe(undefined);
    expect(counts).toHaveLength(1);
    expect(row()).toEqual(before);
  });
});

describe('rewind (L06 §5.6, §5.13)', () => {
  it('L06 AC 53: a rewind opens an inherit session that copies taint; clear starts clean', async () => {
    const first = reply('one');
    reply('two');
    const before = service.sessionsList(conversationId)[0]?.id;
    const result = await service.rewind(
      { conversationId, toMessageId: first.messageId, files: 'keep' },
      'local-desktop',
    );
    expect(result.value.composerText).toBe('ask: one');
    expect(h.taintSeeds).toContainEqual([before, result.value.sessionId]);
    const cleared = service.clear(conversationId, 'local-desktop').value.sessionId;
    expect(h.taintSeeds.some(([, to]) => to === cleared)).toBe(false);
    const rows = texts(conversationId);
    expect(rows).toEqual([]);
  });

  it('L06 AC 71: a second rewind into the parent opens under that parent; a rewind before a clear is invalid', async () => {
    const first = reply('one');
    const second = reply('two');
    const parent = service.sessionsList(conversationId)[0]?.id;
    await service.rewind(
      { conversationId, toMessageId: second.messageId, files: 'keep' },
      'local-desktop',
    );
    const again = await service.rewind(
      { conversationId, toMessageId: first.messageId, files: 'keep' },
      'local-desktop',
    );
    const row = h.db.conn
      .prepare('select parent_session_id from sessions where id = ?')
      .get(again.value.sessionId);
    expect(row).toEqual({ parent_session_id: parent });
    service.clear(conversationId, 'local-desktop');
    await expect(
      service.rewind(
        { conversationId, toMessageId: first.messageId, files: 'keep' },
        'local-desktop',
      ),
    ).rejects.toMatchObject({ code: 'rewind.invalid_point' });
  });

  it('marks the messages from the target on as rewound and refuses while busy', async () => {
    const first = reply('one');
    reply('two');
    await service.rewind(
      { conversationId, toMessageId: first.messageId, files: 'keep' },
      'local-desktop',
    );
    const branches = h.db.conn.prepare('select branch from messages order by ord').pluck().all();
    expect(branches).toEqual(['rewound', 'rewound', 'rewound', 'rewound']);
    const busy = h.send(conversationId, 'running now');
    await expect(
      service.rewind(
        { conversationId, toMessageId: busy.messageId, files: 'keep' },
        'local-desktop',
      ),
    ).rejects.toMatchObject({ code: 'conversation.busy' });
  });

  it('restores preimages of the target run and later runs, refusing a conflict unless forced', async () => {
    const current = new Map<string, string | null>([['/w/a.txt', 'c'.repeat(64)]]);
    const restored: string[] = [];
    h.ctx.rewindFiles = {
      currentSha256: (path) => Promise.resolve(current.get(path) ?? null),
      restore: (path, blobId) => {
        restored.push(`${path}:${String(blobId)}`);
        return Promise.resolve();
      },
    };
    const first = reply('edit');
    const store = createCheckpointStore(h.ctx);
    h.db.write((tx) => {
      store.recordPreimage(tx, { runId: first.runId, path: '/w/a.txt', blobId: null, mode: null });
      store.recordAfter(tx, { runId: first.runId, path: '/w/a.txt', sha256: 'b'.repeat(64) });
    });
    const input = { conversationId, toMessageId: first.messageId, files: 'restore' as const };
    await expect(service.rewind(input, 'local-desktop')).rejects.toMatchObject({
      code: 'rewind.conflict',
    });
    const done = await service.rewind({ ...input, force: true }, 'local-desktop');
    expect(done.value.restoredPaths).toEqual(['/w/a.txt']);
    expect(restored).toEqual(['/w/a.txt:null']);
  });

  it('adv-m3 engine #9: a send while the restore writes files is refused; the rewind commits', async () => {
    const first = reply('edit');
    const store = createCheckpointStore(h.ctx);
    h.db.write((tx) => {
      store.recordPreimage(tx, { runId: first.runId, path: '/w/a.txt', blobId: null, mode: null });
      store.recordAfter(tx, { runId: first.runId, path: '/w/a.txt', sha256: 'b'.repeat(64) });
    });
    let refused: unknown;
    h.ctx.rewindFiles = {
      currentSha256: () => Promise.resolve('b'.repeat(64)),
      restore: () => {
        // A send lands while the tree is being rolled back.
        try {
          h.send(conversationId, 'racing send');
        } catch (error) {
          refused = error;
        }
        return Promise.resolve();
      },
    };
    const done = await service.rewind(
      { conversationId, toMessageId: first.messageId, files: 'restore' },
      'local-desktop',
    );
    expect(refused).toMatchObject({ code: 'conversation.busy' });
    expect(done.value.restoredPaths).toEqual(['/w/a.txt']);
    // The lock is gone once the rewind committed.
    expect(h.send(conversationId, 'after the rewind').runId).toBeDefined();
  });

  it('a restore without a checkpoint fails rewind.no_checkpoint', async () => {
    const first = reply('no files');
    await expect(
      service.rewind(
        { conversationId, toMessageId: first.messageId, files: 'restore' },
        'local-desktop',
      ),
    ).rejects.toMatchObject({ code: 'rewind.no_checkpoint' });
  });
});

describe('deep links (L06 §5.18)', () => {
  it('L06 AC 46: ?session= and ?message= deep links resolve through messages.list { sessionId } and messages.around', () => {
    const first = reply('one');
    reply('two');
    const before = service.sessionsList(conversationId).at(-1)?.id ?? '';
    service.clear(conversationId, 'local-desktop');
    const third = reply('three');
    // The active session's range no longer holds the cleared messages …
    const active = service.messagesList({ conversationId, limit: 50 }).items.map((m) => m.id);
    expect(active).not.toContain(first.messageId);
    expect(active).toContain(third.messageId);
    // … `?session=` reads the predecessor by id …
    const old = service.messagesList({ conversationId, sessionId: before, limit: 50 });
    expect(old.items.map((m) => m.id)).toContain(first.messageId);
    expect(old.items.map((m) => m.id)).not.toContain(third.messageId);
    // … and `?message=` centres any message, in whichever session it lives.
    const around = service.messagesAround({
      conversationId,
      messageId: first.agentMessageId,
      before: 1,
      after: 1,
    });
    expect(around.items.map((m) => m.id)).toEqual([
      first.messageId,
      first.agentMessageId,
      expect.any(String),
    ]);
    expect(() =>
      service.messagesAround({
        conversationId,
        messageId: 'msg_01JM0CK0000000000000000099',
        before: 1,
        after: 1,
      }),
    ).toThrow(expect.objectContaining({ code: 'message.not_found' }));
    // Hidden conversations stay out of the list unless asked for (the list half, conversations.test.ts).
    const hidden = h.extraConversation(agentId);
    h.db.write((tx) =>
      tx.conn.prepare('update conversations set hidden = 1 where id = ?').run(hidden),
    );
    const ids = (includeHidden: boolean) =>
      h.conversations.list({ limit: 50, includeHidden }, 'local-desktop').items.map((c) => c.id);
    expect(ids(false)).not.toContain(hidden);
    expect(ids(true)).toContain(hidden);
  });
});

describe('conversation side effects (L06 §3.2, §5.10)', () => {
  it('L06 AC 26: markRead from one client clears the count for all; markUnread sets it before the latest agent message', () => {
    reply('one');
    reply('two');
    expect(h.conversations.get(conversationId)?.unread).toBe(2);
    h.conversations.markRead({ id: conversationId }, 'local-desktop');
    expect(h.conversations.get(conversationId)?.unread).toBe(0);
    h.conversations.markUnread(conversationId, 'local-desktop');
    expect(h.conversations.get(conversationId)?.unread).toBe(1);
  });

  it('get returns the non-terminal runs; delete and archive refuse while busy unless forced', () => {
    const run = h.send(conversationId, 'busy').runId;
    expect(h.conversations.detail(conversationId).runs.map((r) => r.id)).toEqual([run]);
    expect(() => h.conversations.remove(conversationId, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'conversation.busy' }),
    );
    expect(() => h.conversations.archive({ id: conversationId }, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'conversation.busy' }),
    );
    h.conversations.archive({ id: conversationId, force: true }, 'local-desktop');
    expect(h.status(run)).toBe('cancelled');
    expect(h.conversations.get(conversationId)?.status).toBe('archived');
  });

  it('L06 AC 48: switchModel emits one conversation.updated with changed = [model] and no events row', () => {
    service.switchModel(
      { id: conversationId, modelId: MODEL_B, providerConnectionId: PRV_A },
      'local-desktop',
    );
    expect(h.bus.emitted.map((e) => [e.name, (e.payload as { changed: unknown }).changed])).toEqual(
      [['conversation.updated', ['model']]],
    );
    expect(
      h.db.conn
        .prepare("select count(*) from events where name = 'conversation.updated'")
        .pluck()
        .get(),
    ).toBe(0);
    expect(h.conversations.get(conversationId)?.modelId).toBe(MODEL_B);
  });

  it('R5731: the note of a switch names the model of before too, and the same model only once', () => {
    const switchTo = (modelId: string) =>
      service.switchModel(
        { id: conversationId, modelId, providerConnectionId: PRV_A },
        'local-desktop',
      );
    switchTo(MODEL_A);
    switchTo(MODEL_B);
    switchTo(MODEL_B);
    const notes = h.db.conn
      .prepare('select notice from messages where notice is not null order by ord')
      .pluck()
      .all() as string[];
    const slug = (id: string) => id.slice(id.indexOf(':') + 1);
    const names = notes.map((note) => (JSON.parse(note) as { params: object }).params);
    expect(names.at(-2)).toEqual({ from: slug(MODEL_A), model: slug(MODEL_B) });
    expect(names.at(-1)).toEqual({ model: slug(MODEL_B) });
  });

  it('switchModel requeues a run held on usage-limit (row 30)', () => {
    const { runId } = h.send(conversationId, 'x');
    h.core.transitions.apply(runId, 'usage_limit', 'system');
    service.switchModel(
      { id: conversationId, modelId: MODEL_B, providerConnectionId: PRV_A },
      'local-desktop',
    );
    expect(h.run(runId)).toMatchObject({ model_id: MODEL_B });
    expect(['queued', 'running']).toContain(h.status(runId));
  });

  it('sending into an archived conversation reopens it', () => {
    h.conversations.archive({ id: conversationId }, 'local-desktop');
    h.send(conversationId, 'hello again');
    expect(h.conversations.get(conversationId)?.status).toBe('active');
  });
});

describe('ports offered to other modules', () => {
  it('L06 AC 29: liveFacts reports the §5.14 facts for each run phase', () => {
    const { runId } = h.send(conversationId, 'x');
    const facts = () => h.core.liveFacts.forAgent(agentId).find((f) => f.runId === runId);
    expect(facts()).toMatchObject({ state: 'running', openStep: null, streamingText: false });
    const messageId = h.core.writer.startAgentMessage(runId, agentId);
    expect(facts()).toMatchObject({ streamingText: false });
    h.core.writer.delta(messageId, 'text', 'hi');
    expect(facts()).toMatchObject({ openStep: 'model', streamingText: true });
    h.core.writer.complete(messageId, 'complete');
    h.core.transitions.apply(runId, 'approval_requested', 'system');
    expect(facts()).toMatchObject({
      state: 'waiting_approval',
      request: { key: 'agent.activity.waiting' },
    });
    h.core.transitions.apply(runId, 'answered', 'local-desktop');
    h.core.transitions.apply(runId, 'final', 'system');
    expect(facts()).toMatchObject({ state: 'completed' });
    expect(facts()?.endedAt).not.toBeNull();
  });

  it('L06 AC 49: toolFinished lists the run tool.finished events with classes; pathsHeldOpen follows the run', () => {
    const { runId } = h.send(conversationId, 'x');
    const sessionId = service.sessionsList(conversationId)[0]?.id ?? '';
    const steps = [h.ids.next('stp'), h.ids.next('stp')];
    h.db.write((tx) => {
      for (const [i, stepId] of steps.entries()) {
        h.core.log.append(tx, sessionId, {
          type: 'tool.requested',
          principal: 'system',
          runId,
          stepId,
          payload: {
            stepId,
            runId,
            toolName: `tool_${i}`,
            classes: i === 0 ? ['read'] : ['write', 'net'],
          },
        });
        h.core.log.append(tx, sessionId, {
          type: 'tool.finished',
          principal: 'system',
          runId,
          stepId,
          payload: { stepId, runId, resultBytes: 10, truncated: false },
        });
      }
    });
    expect(
      h.core.toolEvents.toolFinished(runId).map((e) => [e.stepId, e.toolName, e.classes]),
    ).toEqual([
      [steps[0], 'tool_0', ['read']],
      [steps[1], 'tool_1', ['write', 'net']],
    ]);
    h.core.registry.hold(runId, '/w/file.txt');
    expect(h.core.registry.pathsHeldOpen(agentId)).toEqual(['/w/file.txt']);
    h.core.transitions.apply(runId, 'final', 'system');
    expect(h.core.registry.pathsHeldOpen(agentId)).toEqual([]);
  });

  it('L06 AC 58: message documents join text blocks, are null once purged, carry hidden', () => {
    const { agentMessageId } = reply('searchable words');
    const source = messageSearchSource(h.db);
    expect(source.document(agentMessageId)).toMatchObject({
      body: 'searchable words',
      hidden: false,
      parentId: conversationId,
    });
    h.db.write((tx) =>
      tx.conn.prepare('update conversations set hidden = 1 where id = ?').run(conversationId),
    );
    expect(source.document(agentMessageId)?.hidden).toBe(true);
    h.db.write((tx) =>
      tx.conn.prepare('delete from conversations where id = ?').run(conversationId),
    );
    expect(source.document(agentMessageId)).toBeNull();
  });

  it('L06 AC 42: the contract has no blocks.answer, runs.runAnyway, runs.resolveUnknown or guardrails.extendRunBudget', () => {
    const c = contract as unknown as Record<string, Record<string, unknown> | undefined>;
    expect(c['blocks']?.['answer']).toBeUndefined();
    expect(c['runs']?.['runAnyway']).toBeUndefined();
    expect(c['runs']?.['resolveUnknown']).toBeUndefined();
    expect(c['guardrails']?.['extendRunBudget']).toBeUndefined();
  });
});
