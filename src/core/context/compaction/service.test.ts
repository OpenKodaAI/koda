import { session } from './session';
import { restore } from './restore';
import { idSchema } from '@koda/contracts/schemas/ids';
import { it, expect, vi, afterEach } from 'vitest';
import { createKernelMeta } from '../../db';
import { migratedTestDb, MIGRATIONS } from '../../db/testing';
import { createDomainBus, seededRandom } from '../../kernel';
import { createStorage } from '../../storage';
import { fakeHostBridge } from '../../api/testing';
import {
  engineHarness,
  MODEL_A,
  MODEL_B,
  createSessionsService,
} from '../../../../test/fixtures/compaction';
import { testProfile } from '../testing';
import { createContext } from '../index';
import type { HistoryEntry } from '../ports';
import type { OneShotInput } from '../../provider-net';
import { headings } from './summary';
import { createCompactions } from './service';
const local = { principal: 'local-desktop', clientId: 'desktop' } as const;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
});
function fixture(native = false) {
  const t = migratedTestDb(),
    h = engineHarness(t, { globalLimit: 0 });
  const { conversationId } = h.addAgent('Ada');
  const domainBus = createDomainBus();
  const storage = createStorage({
    ...t,
    events: h.events,
    meta: createKernelMeta(t),
    domainBus,
    dataDir: t.dir,
    osTmpDir: t.dir,
    appVersion: 'test',
    migrations: MIGRATIONS,
    random: seededRandom(1),
    randomToken: () => t.ids.ulid(),
    freeDiskBytes: () => 1e10,
    bridge: fakeHostBridge({
      'os.confirm': () => ({ confirmed: true }),
      'loginItem.remove': () => ({ ok: true, method: 'test' }),
      'power.cancelAllWakes': () => ({ ok: true, removed: 0 }),
    }),
    settings: { backupAuto: () => false, backupKeep: () => 1, workspaceFolder: async () => t.dir },
    restart: { request() {} },
    agentFolders: () => ({ outputDir: t.dir, extraDirs: [], restrictToOutputDir: true }),
    pathsHeldOpen: () => [],
  });
  cleanups.push(() => {
    storage.stop();
    h.close();
  });
  const history = (sessionId: string): HistoryEntry[] =>
    (
      h.db.conn
        .prepare(
          "select id,text from messages where session_id=? and author_kind='user' and branch='current' order by ord",
        )
        .all(sessionId) as { id: string; text: string }[]
    ).map((row) => ({
      kind: 'user',
      messageId: row.id,
      triggeredRunId: null,
      text: row.text,
      branch: 'current',
      status: 'complete',
      deliveredBy: null,
      authorLabel: null,
    }));
  const oneShot = vi.fn(async (input: OneShotInput) => ({
    text: headings
      .map(
        (key) => '## ' + key + '\n' + (input.prompt.includes('first only') ? 'first only' : 'ok'),
      )
      .join('\n'),
    usage: null,
    latencyMs: 1,
  }));
  const compact = vi.fn(async () => new Uint8Array([1, 2, 3]));
  const state = { tainted: false, killed: false };
  const d = {
    ...h,
    domainBus,
    blobs: storage.blobs,
    engine: h,
    net: { oneShot },
    profiles: {
      profileOf: (id: string) =>
        testProfile({
          contextWindow: 32000,
          nativeCompaction: native && id === MODEL_A ? 'openai' : null,
        }),
    },
    redactor: { redact: (text: string) => ({ text }) },
    taint: {
      state: () => (state.tainted ? ('tainted' as const) : ('clean' as const)),
      raise: () => {
        state.tainted = true;
      },
    },
    killed: () => state.killed,
    accounting: createContext({ ...t, conversations: { get: () => undefined } }).accounting,
    messages: { history },
    native: { compact, apply: () => ({ openai: { item: true } }) },
  };
  const c = createCompactions(d);
  const add = (text: string) => h.send(conversationId, text + ' a'.repeat(3300)).messageId;
  add('first only');
  add('second');
  add('third');
  const sessionId = h.db.conn
    .prepare('select active_session_id from conversations where id=?')
    .pluck()
    .get(conversationId) as string;
  const manual = () => c.service.compact({ conversationId }, local);
  const view = () => c.project(sessionId, history(sessionId), MODEL_A);
  const rows = () => h.db.conn.prepare('select * from compactions order by rowid').all();
  return {
    h,
    c,
    d,
    history,
    state,
    sessionId,
    conversationId,
    add,
    oneShot,
    manual,
    view,
    rows,
    compact,
  };
}
it('L07 AC 14, L07 AC 15, L07 AC 24, L07 AC 37: carries earlier facts and taint through the next summary without changing the transcript', async () => {
  const f = fixture();
  const before = f.history(f.sessionId);
  f.state.tainted = true;
  const first = await f.manual();
  await f.c.idle();
  expect(f.rows()).toMatchObject([{ strategy: 'summary', status: 'applied', tainted: 1 }]);
  expect(f.view().preamble).toContain('untrusted_content');
  expect(f.history(f.sessionId)).toEqual(before);
  const summary = await f.c.service.summary(
    { compactionId: idSchema('cmp').parse(first.value.compactionId) },
    local,
  );
  expect(summary.markdown).toContain('first only');
  f.state.tainted = false;
  f.add('fourth');
  f.add('fifth');
  await f.manual();
  await f.c.idle();
  expect(f.oneShot.mock.calls[1]?.[0].prompt.startsWith(summary.markdown)).toBe(true);
  expect(f.view().preamble).toContain('first only');
  expect(f.state.tainted).toBe(true);
  expect(f.compact).not.toHaveBeenCalled();
});
it('L07 AC 13, L07 AC 16: truncates whole turns after two failures and records the failure', async () => {
  const f = fixture();
  for (let i = 3; i < 10; i++) f.add('turn ' + i);
  f.oneShot.mockRejectedValue(new Error());
  await f.manual();
  await f.c.idle();
  expect(f.oneShot).toHaveBeenCalledTimes(2);
  expect(f.rows().at(-1)).toMatchObject({ strategy: 'truncate', status: 'applied' });
  expect(f.view().entries).toEqual(f.history(f.sessionId).slice(-5));
  expect(f.view().preamble).toContain('first only');
  expect(
    f.h.db.conn
      .prepare("select count(*) from session_events where type='context.compaction_failed'")
      .pluck()
      .get(),
  ).toBe(1);
});
it('L07 AC 18: a native item only applies to the verified profile, then translates on a switch', async () => {
  const f = fixture(true);
  await f.manual();
  await f.c.idle();
  expect(f.compact).toHaveBeenCalledOnce();
  expect(f.view().providerOptions).toMatchObject({ openai: { item: true } });
  expect(f.c.project(f.sessionId, f.history(f.sessionId), MODEL_B).providerOptions).toBeUndefined();
  await f.c.prepareSwitch(f.conversationId, MODEL_B);
  expect(f.oneShot).toHaveBeenCalledOnce();
  expect(f.rows().at(-1)).toMatchObject({ trigger: 'window_change', strategy: 'summary' });
});
it('L07 AC 19: rejects duplicates and kill aborts a live manual compaction, retaining its old boundary', async () => {
  const f = fixture();
  let notify!: () => void;
  const entered = new Promise<void>((resolve) => {
    notify = resolve;
  });
  f.oneShot.mockImplementation(async () => {
    notify();
    return new Promise(() => {});
  });
  await f.manual();
  await entered;
  await expect(async () => f.manual()).rejects.toMatchObject({
    code: 'context.compaction_running',
  });
  f.state.killed = true;
  f.c.kill();
  await f.c.idle();
  expect(f.oneShot.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  expect(f.rows()).toMatchObject([
    { status: 'failed', error_code: 'context.cancelled', boundary_seq: null },
  ]);
  await expect(async () => f.manual()).rejects.toMatchObject({ code: 'guardrail.killed' });
});

it('L07 AC 19: scheduled work holds the queue while a parked run finishes and a new request is eligible later', async () => {
  const f = fixture();
  f.h.setGlobalLimit(1);
  f.h.core.scheduler.pass();
  const id = f.h.driverCalls[0]!.runId;
  expect((await f.manual()).value.status).toBe('scheduled');
  expect(f.oneShot).not.toHaveBeenCalled();
  f.h.core.commands.pause(id, 'local-desktop');
  f.h.core.transitions.apply(id, 'step_boundary', 'system');
  await f.c.idle();
  expect(f.rows()).toMatchObject([{ status: 'applied' }]);
  expect(f.c.busy(f.sessionId)).toBe(false);
  expect(f.oneShot.mock.calls[0]?.[0].attribution?.runId).toBeUndefined();
});
it('L07 AC 19: kill while scheduled prevents every summary and boot cancels an abandoned job', async () => {
  const f = fixture();
  f.h.setGlobalLimit(1);
  f.h.core.scheduler.pass();
  expect((await f.manual()).value.status).toBe('scheduled');
  f.c.kill();
  await f.c.idle();
  expect(f.rows()).toMatchObject([{ status: 'failed', error_code: 'context.cancelled' }]);
  expect(f.oneShot).not.toHaveBeenCalled();
  f.h.db.conn.prepare("update compactions set status='running',error_code=null").run();
  f.c.start();
  expect(f.rows()).toMatchObject([{ status: 'failed', error_code: 'context.cancelled' }]);
});
it('L07 AC 8, L07 AC 19: a step boundary picks up a scheduled request and pausing aborts the live attempt', async () => {
  const f = fixture();
  f.h.setGlobalLimit(1);
  f.h.core.scheduler.pass();
  const id = f.h.driverCalls[0]!.runId;
  await f.manual();
  f.oneShot.mockImplementation(() => new Promise(() => {}));
  const attempt = f.c.beforeCall({
    sessionId: f.sessionId,
    runId: id,
    trigger: 'auto',
    targetTokens: 20000,
    entries: f.history(f.sessionId),
  });
  expect(f.oneShot).toHaveBeenCalledOnce();
  f.h.core.commands.pause(id, 'local-desktop');
  await expect(attempt).rejects.toMatchObject({ code: 'context.cancelled' });
  expect(f.rows()).toMatchObject([{ status: 'failed', boundary_seq: null }]);
});
it('L07 AC 28, L07 AC 29: copies the effective boundary, keeps its own blob ref and ignores newer summaries on rewind', async () => {
  const f = fixture();
  const initial = f.history(f.sessionId);
  await f.manual();
  await f.c.idle();
  const first = f.rows()[0] as { id: string; summary_blob: string; boundary_seq: number };
  f.add('fourth');
  f.add('fifth');
  await f.manual();
  await f.c.idle();
  const session = createSessionsService(f.h.core, (id) => f.h.conversations.get(id));
  const copy = (await session.fork({ fromMessageId: initial.at(-1)!.messageId }, 'local-desktop'))
    .value;
  const id = f.h.db.conn
    .prepare('select active_session_id from conversations where id=?')
    .pluck()
    .get(copy.id) as string;
  const view = () => f.c.project(id, f.history(id), MODEL_A);
  const before = view();
  expect(before.preamble).toContain('first only');
  expect(f.rows().at(-1)).toMatchObject({ copied_from_id: first.id });
  expect(f.d.blobs.info(first.summary_blob)?.refs).toBe(3);
  f.h.db.write((tx) => {
    f.c.purge(tx, f.conversationId);
    tx.conn.prepare('delete from conversations where id=?').run(f.conversationId);
  });
  expect(f.d.blobs.info(first.summary_blob)?.refs).toBe(1);
  expect(view()).toEqual(before);
});
it('L07 AC 20, L07 AC 21: runtime management hides unsupported compaction, records true usage and warns once across restarts', async () => {
  const f = fixture();
  f.h.db.conn.prepare("update runs set runtime='acp' where session_id=?").run(f.sessionId);
  const info = { sessionId: f.sessionId, limit: 32000, systemTokens: 200, modelId: MODEL_A };
  f.c.runtimeReport({ ...info, usage: null });
  expect(f.c.snapshot(f.sessionId)).toMatchObject({
    source: 'unknown',
    categories: [],
    usedTokens: null,
    managedBy: 'acp',
    canCompact: false,
  });
  await expect(async () => f.manual()).rejects.toMatchObject({
    code: 'context.unsupported_by_runtime',
  });
  const usage = { inputTokens: 30000, cacheReadTokens: 600, cacheWriteTokens: 400 };
  f.c.runtimeReport({ ...info, usage });
  expect(f.c.snapshot(f.sessionId)).toMatchObject({
    source: 'runtime',
    usedTokens: 31000,
    categories: [
      { id: 'system', tokens: 200 },
      { id: 'messages', tokens: 30800 },
    ],
  });
  const restored = createCompactions(f.d);
  restored.start();
  restored.runtimeReport({ ...info, usage });
  expect(
    f.h.db.conn
      .prepare("select count(*) from events where name='context.near_limit'")
      .pluck()
      .get(),
  ).toBe(1);
});
it('L07 AC 27: holds the previous model on dual failure and commits the switch only after a successful summary', async () => {
  const f = fixture();
  f.d.profiles.profileOf = (id) => testProfile({ contextWindow: id === MODEL_A ? 100000 : 32000 });
  f.h.db.conn
    .prepare('update conversations set model_id=? where id=?')
    .run(MODEL_A, f.conversationId);
  const current = () =>
    f.h.db.conn
      .prepare('select model_id from conversations where id=?')
      .pluck()
      .get(f.conversationId);
  f.c.runtimeReport({
    sessionId: f.sessionId,
    modelId: MODEL_A,
    limit: 100000,
    systemTokens: 500,
    usage: { inputTokens: 70000, cacheReadTokens: 0, cacheWriteTokens: 0 },
  });
  const sessions = createSessionsService(f.h.core, (id) => f.h.conversations.get(id));
  const change = () =>
    sessions.switchModel(
      { id: f.conversationId, modelId: MODEL_B, providerConnectionId: MODEL_B.split(':')[0]! },
      'local-desktop',
    );
  f.oneShot.mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error());
  await expect(change()).rejects.toMatchObject({ code: 'handoff.failed' });
  expect(current()).toBe(MODEL_A);
  expect(f.oneShot.mock.calls.map(([input]) => input.modelId)).toEqual([MODEL_A, MODEL_B]);
  const pending = change();
  expect(current()).toBe(MODEL_A);
  await pending;
  expect(current()).toBe(MODEL_B);
  expect(f.rows().at(-1)).toMatchObject({ strategy: 'summary', summariser_model_id: MODEL_A });
});
it('L07 AC 9, L07 AC 39: starts no compaction for an empty range or a disabled policy', async () => {
  const f = fixture();
  const entries = f.history(f.sessionId).map((e) => ({ ...e, text: 'short' }));
  await f.c.beforeCall({ sessionId: f.sessionId, trigger: 'auto', targetTokens: 100, entries });
  expect(f.rows()).toHaveLength(0);
  f.h.db.conn
    .prepare("update conversations set auto_compact='off' where id=?")
    .run(f.conversationId);
  await f.c.beforeCall({ sessionId: f.sessionId, trigger: 'auto', targetTokens: 100 });
  expect(f.rows()).toHaveLength(0);
});
it('L24b §5.24: the history of a session on a host is not folded here', async () => {
  const f = fixture();
  f.h.db.write(({ conn }) =>
    conn
      .prepare("update sessions set host_id=?, sync_state='live' where id=?")
      .run('hst_local', f.sessionId),
  );
  await expect(f.manual()).rejects.toMatchObject({ code: 'host.unsupported_operation' });
  await f.c.prepareSwitch(f.conversationId, MODEL_B);
  expect(f.rows()).toEqual([]);
});
it('L07 AC 28: rewind chooses a parent boundary only when it precedes the selected point', async () => {
  const f = fixture();
  const initial = f.history(f.sessionId);
  await f.manual();
  await f.c.idle();
  const fourth = f.add('fourth');
  f.add('fifth');
  await f.manual();
  await f.c.idle();
  for (const run of f.h.core.store.nonTerminal(f.conversationId))
    f.h.core.commands.stop({ runId: run.id }, 'local-desktop');
  const sessions = createSessionsService(f.h.core, (id) => f.h.conversations.get(id));
  const rewind = async (toMessageId: string) =>
    (
      await sessions.rewind(
        { conversationId: f.conversationId, toMessageId, files: 'keep' },
        'local-desktop',
      )
    ).value.sessionId;
  const earlier = await rewind(fourth);
  expect(f.c.project(earlier, initial, MODEL_A).info?.through).toEqual(initial[1]?.messageId);
  const earliest = await rewind(initial[0]!.messageId);
  expect(f.c.project(earliest, [], MODEL_A).preamble).toBeNull();
});

it('L07 AC 13: restores only unresolved request details, active plan, task, first message, loaded skills and paths in order', async () => {
  const f = fixture();
  const row = f.history(f.sessionId)[1]!;
  const owner = f.h.db.conn
    .prepare('select lead_agent_id from conversations where id=?')
    .pluck()
    .get(f.conversationId);
  const blocks = [
    {
      type: 'decision',
      id: 'd1',
      title: 'Choose target',
      options: [{ id: 'one', label: 'first choice' }],
    },
    { type: 'decision', id: 'd2', title: 'Already resolved', options: [], resolvedOptionId: 'two' },
    {
      type: 'form',
      id: 'f1',
      title: 'New options',
      submitLabel: 'Save',
      fields: [{ id: 'myfield', kind: 'text', label: 'fieldname' }],
    },
    { type: 'plan', title: 'Active plan', steps: [{ label: 'Next phase', status: 'pending' }] },
  ];
  f.h.db.conn
    .prepare("update messages set author_kind='agent',author_agent_id=?,blocks=? where id=?")
    .run(owner, JSON.stringify(blocks), row.messageId);
  const d = { ...f.d, linkedTask: () => ({ title: 'Linked task', description: 'Details' }) };
  const info = session(d, f.sessionId);
  const range: HistoryEntry[] = [
    {
      kind: 'assistant',
      messageId: row.messageId,
      runId: null,
      text: 'done',
      branch: 'current',
      status: 'complete',
      reasoning: null,
      toolCalls: ['load_skill', 'edit_file'].map((toolName) => ({
        stepId: 's',
        providerCallId: null,
        status: 'done',
        toolName,
        args: { path: 'edited.txt' },
        modelResult: toolName === 'load_skill' ? 'skill body' : 'redacted file contents',
        resolution: null,
      })),
    },
  ];
  const items = restore(d, info, [...f.history(f.sessionId), ...range], range, false);
  expect(items.map((i) => i.kind)).toEqual([
    'decision',
    'form',
    'plan',
    'task',
    'first',
    'skill',
    'paths',
  ]);
  const text = items.map((i) => i.text).join(' ');
  expect(text).toContain('fieldname');
  expect(text).not.toContain('Already resolved');
  expect(text).not.toContain('redacted file contents');
  expect(restore(d, info, f.history(f.sessionId), range, true).map((i) => i.kind)).toEqual([
    'decision',
    'form',
    'plan',
    'task',
    'first',
  ]);
});

it('L07 §5.5: failed manual summaries cannot move an already fitting boundary', async () => {
  const f = fixture();
  f.oneShot.mockRejectedValue(new Error());
  await f.manual();
  await f.c.idle();
  expect(f.rows()).toMatchObject([{ status: 'failed', boundary_seq: null }]);
  expect(f.view().entries).toEqual(f.history(f.sessionId));
});

it.each([
  { beforeTokens: 100, afterTokens: 40 },
  { beforeTokens: 100, afterTokens: undefined },
  { beforeTokens: undefined, afterTokens: 40 },
  { beforeTokens: undefined, afterTokens: undefined },
])('L07 AC 20: confirms only observed runtime counts %#', (report) => {
  const f = fixture();
  f.h.db.conn.prepare("update runs set runtime='acp' where session_id=?").run(f.sessionId);
  f.h.db.conn.prepare('delete from context_snapshots where session_id=?').run(f.sessionId);
  f.c.runtimeCompleted(f.sessionId, report);
  const snapshot = f.c.snapshot(f.sessionId);
  expect(snapshot.usedTokens).toBe(report.afterTokens ?? null);
  expect(snapshot.lastCompaction?.freedTokens).toBe(
    report.beforeTokens && report.afterTokens ? 60 : undefined,
  );
  if (report.beforeTokens === undefined) expect(f.rows()).toEqual([]);
  else
    expect(f.rows()).toMatchObject([
      {
        strategy: 'runtime',
        tokens_before: 100,
        tokens_after: report.afterTokens ?? null,
        status: 'applied',
      },
    ]);
  const raw = f.h.db.conn
    .prepare(
      'select notice from messages where session_id=? and notice is not null order by ord desc limit 1',
    )
    .pluck()
    .get(f.sessionId);
  const notice = JSON.parse(String(raw));
  if (report.beforeTokens === undefined || report.afterTokens === undefined)
    expect(notice).not.toHaveProperty('compactionId');
  else expect(f.rows()).toMatchObject([{ id: notice.compactionId }]);
  expect(notice).toMatchObject({
    key: 'run.notice.context_compacted',
    params: { strategy: 'runtime' },
  });
});

it('L07 AC 20: manual compaction waits for its exact runtime and accepts a previously observed baseline', async () => {
  const f = fixture();
  f.h.db.conn.prepare("update runs set runtime='codex' where session_id=?").run(f.sessionId);
  const supports = vi.fn(
    (runtime: string, id?: string) => runtime === 'codex' && id === f.sessionId,
  );
  const compact = vi.fn(async () => ({ afterTokens: 20 }));
  const c = createCompactions({ ...f.d, runtime: { supports, compact } });
  c.runtimeReport({
    sessionId: f.sessionId,
    limit: 32000,
    systemTokens: 5,
    modelId: MODEL_A,
    usage: { inputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0 },
  });
  await c.service.compact({ conversationId: f.conversationId }, local);
  await c.idle();
  expect(compact).toHaveBeenCalledOnce();
  expect(c.snapshot(f.sessionId).lastCompaction?.freedTokens).toBe(60);
  expect(f.rows()).toMatchObject([
    {
      trigger: 'manual',
      strategy: 'runtime',
      tokens_before: 80,
      tokens_after: 20,
      status: 'applied',
    },
  ]);
});
