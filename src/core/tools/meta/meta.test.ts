import { discoveryFixture } from '../testing/dynamic';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_TOOLS } from '../../../../test/fixtures/tools';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { defineTool } from '../registry/spec';
import { toolHarness, type ToolHarness } from '../testing/harness';
import { testSpecs } from '../testing/specs';
import { RoutineCreateSchema } from './routine-input';
import { sessionTools } from './deferred';
import { specFromFixture } from './fixture';
import { loadTools, toolSearchTool } from './tool-search';
import { toolCallRow, workBlocks, type ToolCallRowInput } from './view';

let t: MigratedTestDb;
let discovery: ReturnType<typeof discoveryFixture>;
let h: ToolHarness;
beforeEach(() => {
  t = migratedTestDb();
  discovery = discoveryFixture(t);
  const s = testSpecs();
  h = toolHarness(t, {
    dynamic: discovery.source,
    specs: [
      s.echo,
      defineTool({
        ...s.write,
        name: 'routine_create',
        input: RoutineCreateSchema,
        group: 'routines',
        description: 'Create a scheduled routine that runs a prompt',
      }),
    ],
  });
  h.registry.register(
    toolSearchTool({ db: t.db, clock: t.clock, log: h.session.log, registry: h.registry }),
  );
  h.registry.sync();
});
afterEach(() => t.close());

function insertForeign(
  name: string,
  origin: 'mcp' | 'integration',
  description: string,
  tokens = 9_000,
) {
  discovery.add(name, { origin, description, tokenEstimate: tokens });
}

const ctx = () => ({
  runId: h.runId,
  sessionId: h.sessionId,
  agentId: h.agentId,
  visible: ['read', 'write', 'network'] as const,
  tainted: false,
  contextWindow: 200_000,
});

describe('deferred loading and tool_search (L08 §5.8)', () => {
  it('L08 AC 16: over 15,000 tokens the deferrable tools are deferred; tool_search finds and loads a native, an integration and an MCP tool', async () => {
    insertForeign('linear_create_issue', 'integration', 'Create an issue in Linear');
    insertForeign('github_mcp_search_issues', 'mcp', 'Search GitHub issues through MCP');
    const before = h.registry.exposed(ctx());
    expect(before.deferredActive).toBe(true);
    expect(before.names).toEqual(['echo', 'tool_search']);
    const usage = sessionTools({ db: t.db, registry: h.registry, settings: h.settings }, h);
    expect(usage.deferred).toEqual([
      { id: 'tools', tokens: expect.any(Number), count: 1 },
      { id: 'integrations', tokens: 18_000, count: 2 },
    ]);

    for (const query of ['routine', 'linear issue', 'github issues']) {
      t.clock.advance(1_000);
      const out = await h.pipeline.run(
        h.call('tool_search', { query }),
        new AbortController().signal,
      );
      expect(out.status).toBe('done');
    }
    const after = h.registry.exposed(ctx());
    // Loaded tools come after the always-loaded set, in load order (cached prefix stays valid).
    expect(after.names.slice(0, 3)).toEqual(['echo', 'tool_search', 'routine_create']);
    expect([...after.names.slice(3)].sort()).toEqual([
      'github_mcp_search_issues',
      'linear_create_issue',
    ]);
    expect(h.session.events(h.sessionId).filter((e) => e.type === 'tools.loaded')).toHaveLength(2);
    expect(sessionTools({ db: t.db, registry: h.registry, settings: h.settings }, h)).toMatchObject(
      { deferred: [] },
    );
  });

  it('L08 AC 46: loading a 65th deferred tool evicts the least recently used one', () => {
    for (let i = 0; i < 65; i += 1) {
      t.clock.advance(1);
      t.db.write((tx) => loadTools(tx, h.sessionId, [`tool_${i}`], t.clock.now()));
    }
    const names = t.db.conn
      .prepare('select tool_name from session_tools where session_id = ?')
      .pluck()
      .all(h.sessionId);
    expect(names).toHaveLength(64);
    expect(names).not.toContain('tool_0');
    expect(names).toContain('tool_64');
  });

  it('an FTS query with operators or quotes is searched as plain words', async () => {
    insertForeign('linear_create_issue', 'integration', 'Create an issue in Linear');
    insertForeign('other_mcp', 'mcp', 'Something else entirely');
    const out = await h.pipeline.run(
      h.call('tool_search', { query: 'issue" OR NEAR(* -' }),
      new AbortController().signal,
    );
    expect(out.status).toBe('done');
    expect(out.modelResult).toContain('linear_create_issue');
  });
});

const base: ToolCallRowInput = {
  stepId: 'stp_1',
  toolName: 'read_file',
  status: 'done',
  viewKind: 'read',
  target: 'src/a.ts',
  preview: null,
  errorCode: null,
  added: null,
  removed: null,
};

describe('view mapper (L08 §9.1)', () => {
  it('L08 AC 17: shows what a failed tool of a CLI said, and its web search as one', () => {
    const call = { ...base, toolName: 'mcp__docs__find', viewKind: 'tool' };
    const failed = { ...call, status: 'failed' as const };
    expect(
      toolCallRow({ ...failed, errorCode: 'runtime.tool_failed', preview: 'No such page' }),
    ).toMatchObject({ status: 'failed', output: 'No such page' });
    expect(toolCallRow({ ...failed, errorCode: 'runtime.tool_failed' })).toMatchObject({
      output: 'runtime.tool_failed',
    });
    expect(toolCallRow({ ...failed, errorCode: 'fs.not_found', preview: 'x' })).toMatchObject({
      output: 'fs.not_found',
    });
    expect(toolCallRow({ ...base, toolName: 'WebSearch', viewKind: 'web' })).toMatchObject({
      labelKey: 'tool.label.searched_web',
    });
  });

  it('L08 AC 17: maps each tool to its ToolCall.kind, label key and status', () => {
    expect(toolCallRow(base)).toEqual({
      id: 'stp_1',
      kind: 'read',
      label: 'read_file',
      labelKey: 'tool.label.read',
      target: 'src/a.ts',
      status: 'done',
    });
    expect(
      toolCallRow({ ...base, toolName: 'shell', viewKind: 'run', status: 'running' }),
    ).toMatchObject({
      kind: 'run',
      labelKey: 'tool.label.running',
      status: 'running',
    });
    expect(
      toolCallRow({ ...base, toolName: 'write_file', viewKind: 'create', added: 3 }),
    ).toMatchObject({
      kind: 'create',
      labelKey: 'tool.label.created',
      added: 3,
    });
    expect(
      toolCallRow({ ...base, toolName: 'edit_file', viewKind: 'edit', added: 2, removed: 1 }),
    ).toMatchObject({ kind: 'edit', labelKey: 'tool.label.edited', added: 2, removed: 1 });
    expect(toolCallRow({ ...base, toolName: 'delete_path', viewKind: 'delete' })?.labelKey).toBe(
      'tool.label.deleted',
    );
    expect(toolCallRow({ ...base, toolName: 'web_search', viewKind: 'web' })?.labelKey).toBe(
      'tool.label.searched_web',
    );
    expect(toolCallRow({ ...base, toolName: 'mcp_x', viewKind: 'tool' })?.labelKey).toBe(
      'tool.label.used',
    );
    expect(toolCallRow({ ...base, viewKind: 'block' })).toBeNull();
    expect(toolCallRow({ ...base, viewKind: 'none' })).toBeNull();
    for (const status of ['pending', 'awaiting_approval'] as const)
      expect(toolCallRow({ ...base, status })?.status).toBe('running');
    for (const status of ['failed', 'denied', 'cancelled', 'unknown', 'skipped'] as const)
      expect(
        toolCallRow({ ...base, status, errorCode: status === 'failed' ? 'fs.not_found' : null })
          ?.status,
      ).toBe('failed');
    expect(toolCallRow({ ...base, status: 'failed', errorCode: 'fs.not_found' })?.output).toBe(
      'fs.not_found',
    );
  });

  it('L08 §6: says that a write waits for the desktop, and believes nobody else', () => {
    const row = (preview: string | null, more: Partial<ToolCallRowInput> = {}) =>
      toolCallRow({ ...base, toolName: 'task_comment', viewKind: 'tool', preview, ...more })?.labelKey; // prettier-ignore
    const kept = JSON.stringify({ comment_id: null, status: 'deferred', callId: base.stepId });
    expect(row(kept)).toBe('tool.label.deferred');
    expect(row(kept, { status: 'cancelled' })).toBe('tool.label.used');
    for (const other of [
      null,
      '"deferred"',
      '{"status":"deferred"',
      kept.replace('stp_1', 'stp_2'),
    ])
      expect(row(other), String(other)).toBe('tool.label.used');
  });

  it('L08 AC 17: groups consecutive rows into work blocks with durationSeconds and status', () => {
    const row = toolCallRow(base);
    if (!row) throw new Error('row');
    const blocks = workBlocks(
      [
        { type: 'row', row, startedAt: 1_000, endedAt: 3_000 },
        { type: 'row', row, startedAt: 3_000, endedAt: 9_400 },
        { type: 'other' },
        { type: 'row', row, startedAt: 20_000, endedAt: null },
      ],
      true,
      25_000,
    );
    expect(blocks.map((b) => [b.durationSeconds, b.status, b.calls.length])).toEqual([
      [8, 'done', 2],
      [5, 'running', 1],
    ]);
    expect(
      workBlocks([{ type: 'row', row, startedAt: 0, endedAt: 2_000 }], false, 9_000)[0]?.status,
    ).toBe('done');
  });
});

describe('fixture tools (M3 breakdown §2.6)', () => {
  it('adapts every fixture tool to a ToolSpec the registry accepts', async () => {
    const exits: number[] = [];
    for (const tool of FIXTURE_TOOLS)
      h.registry.register(specFromFixture(tool, (c) => exits.push(c)));
    expect(h.registry.sync().added).toHaveLength(FIXTURE_TOOLS.length);
    const echo = await h.pipeline.run(
      h.call('fixture_read', { a: 1 }),
      new AbortController().signal,
    );
    expect(echo.modelResult).toBe('{"a":1}');
    const fail = await h.pipeline.run(h.call('fixture_fail', {}), new AbortController().signal);
    expect(fail.errorCode).toBe('tool.unavailable');
    await h.pipeline.run(h.call('fixture_crash', {}), new AbortController().signal);
    expect(exits).toEqual([137]);
  });
});

it('L08 AC 34: a routine webhook input cannot grant its own payload instruction authority', () => {
  const schema = h.registry.spec('routine_create')?.input;
  const base = { name: 'New event', instruction: 'Summarize the event' };
  const hook = { kind: 'webhook', scheme: 'github', filter: '' };
  expect(schema?.safeParse({ ...base, trigger: hook }).success).toBe(true);
  for (const trigger of [hook, { kind: 'event', source: 'github', event: 'issues.opened' }]) {
    for (const payloadIsRequest of [true, false]) {
      expect(
        schema?.safeParse({ ...base, trigger: { ...trigger, payloadIsRequest } }).success,
      ).toBe(false);
    }
  }
});

it('L08 AC 16 ignores stale index text when only native tools are visible', async () => {
  t.db.conn
    .prepare(
      "update tool_definitions_fts set description='privateword' where name='routine_create'",
    )
    .run();
  const result = await h.pipeline.run(
    h.call('tool_search', { query: 'privateword' }),
    new AbortController().signal,
  );
  expect(result.status).toBe('done');
  expect(result.modelResult).not.toContain('routine_create');
  expect(h.session.events(h.sessionId).filter((e) => e.type === 'tools.loaded')).toHaveLength(0);
});
