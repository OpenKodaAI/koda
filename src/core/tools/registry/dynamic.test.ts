import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TOOL_CLASSES, type ToolClass } from '@koda/contracts/entities/tool';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { toolHarness, type ToolHarness } from '../testing/harness';
import type { DynamicToolDefinition, DynamicToolSource } from '../ports';
import { wrapUntrusted } from '../envelope/envelope';
import { sessionTools } from '../meta/deferred';
import { toolSearchTool } from '../meta/tool-search';
import { setOverride } from './overrides';

let t: MigratedTestDb;
let h: ToolHarness;
let live: DynamicToolDefinition[];
let visible: readonly ToolClass[];
const name = 'gmail__send';
const execute = vi.fn(async () => ({ text: 'sent' }));
const send: DynamicToolDefinition = {
  name,
  origin: 'integration',
  originRef: 'gmail',
  description: 'Send email',
  hash: 'a'.repeat(64),
  declared: ['send'],
  defaults: ['network'],
  timeoutMs: 60000,
  tokenEstimate: 21000,
  inputSchema: { type: 'object' },
};
const remote: DynamicToolDefinition = {
  ...send,
  name: 'mcp__repo__remove',
  origin: 'mcp',
  originRef: 'mcp_repo',
  description: 'Remove email',
  declared: ['delete'],
  defaults: ['execute'],
};

beforeEach(() => {
  t = migratedTestDb();
  visible = TOOL_CLASSES;
  live = [send, remote];
  const source: DynamicToolSource = {
    list(ctx) {
      if (!ctx) return live;
      if (ctx.agentId !== h.agentId) return [];
      return live.map((d) =>
        d === send
          ? { ...d, inputSchema: { properties: { koda_account: { enum: ['acc_a', 'acc_b'] } } } }
          : d,
      );
    },
    lookup(key, ctx) {
      return this.list(ctx).find((d) => d.name === key);
    },
    visible: () => visible,
    target: () => ({ accountId: 'acc_a', serverId: null, configHash: 'v1' }),
    execute,
  };
  h = toolHarness(t, { dynamic: source });
  h.registry.register(
    toolSearchTool({ db: t.db, clock: t.clock, log: h.session.log, registry: h.registry }),
  );
  h.registry.sync();
  for (const d of live)
    t.db.conn
      .prepare(
        `insert into tool_definitions
 (name,origin,origin_ref,group_key,description,input_schema,classes,timeout_ms,timeout_max_ms,definition_hash,token_estimate,updated_at)
 values (?,?,?,?,'Unreviewed email','{}','["read"]',5000,5000,?,1,0)`,
      )
      .run(d.name, d.origin, d.originRef, d.origin, d.hash);
});
afterEach(() => t.close());

it('L08 AC 18 recomputes declared risk for both origins and only removes transport defaults', async () => {
  for (const d of live) {
    expect(h.registry.view(d.name).effectiveClasses).toEqual(
      expect.arrayContaining([...d.declared, ...d.defaults]),
    );
    const deps = {
      db: t.db,
      feed: t.feed,
      events: h.events,
      covered: h.covered.covered,
      registry: h.registry,
    };
    h.covered.state.unlocked = false;
    await expect(setOverride(deps, { name: d.name, classes: [] })).rejects.toMatchObject({
      code: 'vault.locked',
    });
    h.covered.state.unlocked = true;
    const { value } = await setOverride(deps, { name: d.name, classes: [] });
    expect(value.effectiveClasses).toEqual(d.declared);
    expect(value.taints).toBe(true);
    expect(h.registry.effectiveFor(d.name, [])).toEqual(d.declared);
  }
});
it('L15 AC 14 and L16 AC 6: search cannot use description terms from an inaccessible sibling', async () => {
  const find = (query: string) =>
    h.pipeline.run(h.call('tool_search', { query }), new AbortController().signal);
  const hidden = await find('unreviewed');
  expect(hidden.status).toBe('done');
  expect(hidden.modelResult).not.toContain(name);
  expect(hidden.modelResult).not.toContain(remote.name);
  expect(t.db.conn.prepare('select count(*) from session_tools').pluck().get()).toBe(0);
  const granted = await find('send');
  expect(granted.modelResult).toContain('Send email');
  expect(granted.modelResult).not.toContain(remote.name);
});
it('L15 AC 14 and L16 AC 6 load only live definitions and preserve scoped schema without starting a server', async () => {
  const defs = () => h.registry.definitionsFor(h.runId, TOOL_CLASSES);
  expect(defs().map((d) => d.name)).toEqual(['tool_search']);
  const result = await h.pipeline.run(
    h.call('tool_search', { query: 'email' }),
    new AbortController().signal,
  );
  expect(result.modelResult).toContain('Send email');
  expect(result.modelResult).not.toContain('Unreviewed');
  expect(defs().find((d) => d.name === name)?.inputSchema).toEqual({
    properties: { koda_account: { enum: ['acc_a', 'acc_b'] } },
  });
  expect(h.registry.detail(name).inputSchema).toEqual({ type: 'object' });
  expect(execute).not.toHaveBeenCalled();
  live = [];
  expect(defs()).toEqual([]);
  expect(sessionTools({ db: t.db, registry: h.registry, settings: h.settings }, h)).toEqual({
    loaded: [],
    deferred: [],
  });
});
it('L15 AC 5 and L16 AC 9 withdraw changed, disallowed and disabled tools before search and usage', async () => {
  live = [remote];
  visible = ['read'];
  const result = await h.pipeline.run(
    h.call('tool_search', { query: 'email' }),
    new AbortController().signal,
  );
  expect(JSON.parse(result.modelResult)).toEqual({ tools: [] });
  expect(sessionTools({ db: t.db, registry: h.registry, settings: h.settings }, h)).toEqual({
    loaded: [],
    deferred: [],
  });
  visible = TOOL_CLASSES;
  expect(
    sessionTools({ db: t.db, registry: h.registry, settings: h.settings }, h).deferred,
  ).toEqual([{ id: 'integrations', count: 1, tokens: 21000 }]);
  t.db.conn.prepare("update tool_definitions set origin_ref='other'").run();
  expect(h.registry.list().filter((d) => d.origin === 'mcp')).toEqual([]);
});

it('L15 AC 14 applies the profile window and sends small approved definitions inline', () => {
  live = [{ ...remote, tokenEstimate: 5000 }];
  const small = h.registry.contextFor(h.runId, TOOL_CLASSES, 32000);
  expect(small.filter((d) => !d.deferred).map((d) => d.name)).toEqual(['tool_search']);
  const large = h.registry.contextFor(h.runId, TOOL_CLASSES, 100000);
  expect(large.filter((d) => !d.deferred).map((d) => d.name)).toEqual([remote.name]);
});

it('L08 AC 6 fails closed without a source, even when the index and search entries remain', () => {
  const plain = toolHarness(t);
  expect(plain.registry.list()).toEqual([]);
  expect(plain.registry.enabled(name)).toBe(false);
  expect(plain.registry.definitionsFor(plain.runId, TOOL_CLASSES)).toEqual([]);
  expect(() => plain.registry.detail(name)).toThrow(
    expect.objectContaining({ code: 'tool.not_found' }),
  );
});

it('L08 AC 18 never authorizes an override from a stale or withdrawn source', async () => {
  const deps = {
    db: t.db,
    feed: t.feed,
    events: h.events,
    covered: h.covered.covered,
    registry: h.registry,
  };
  live = [];
  await expect(setOverride(deps, { name, classes: [] })).rejects.toMatchObject({
    code: 'tool.not_found',
  });
  expect(h.covered.macs).toEqual([]);
  for (const changed of [
    { ...send, hash: 'b'.repeat(64) },
    { ...send, defaults: ['execute'] as const },
    { ...send, declared: ['read'] as const },
    { ...send, originRef: 'replacement' },
  ]) {
    live = [send];
    h.covered.covered.prepare = async () => {
      live = [changed];
      t.db.conn
        .prepare('update tool_definitions set origin_ref=? where name=?')
        .run(changed.originRef, name);
      return {};
    };
    await expect(setOverride(deps, { name, classes: [] })).rejects.toMatchObject({
      code: 'mcp.tool_changed',
    });
  }
  expect(h.covered.macs).toEqual([]);
});

it('L15 AC 14 preserves both delimiters when shortening a wrapped search description', async () => {
  live = [
    {
      ...remote,
      description: wrapUntrusted('Remove email\nsecond line' + 'x'.repeat(2000), {
        id: '123456789abcdef0',
        source: 'mcp',
        origin: remote.name,
      }),
    },
  ];
  const exposed = h.registry.detail(remote.name).description;
  expect(exposed.length).toBeLessThanOrEqual(1024);
  expect(exposed).toContain('</untrusted_content');
  const result = await h.pipeline.run(
    h.call('tool_search', { query: 'email' }),
    new AbortController().signal,
  );
  expect(result.modelResult).toContain('Remove email');
  expect(result.modelResult).toContain('</untrusted_content');
  expect(result.modelResult).not.toContain('second line');
});

it('L08 AC 16 reevaluates text and visibility on successive searches for one name', async () => {
  const search = async (query: string) => {
    const result = await h.pipeline.run(
      h.call('tool_search', { query }),
      new AbortController().signal,
    );
    expect(result.status).toBe('done');
    return result.modelResult;
  };
  live = [send];
  expect(await search('résumé')).not.toContain(name);
  live = [{ ...send, description: 'Résumé incoming' }];
  expect(await search('email')).not.toContain(name);
  visible = [];
  expect(await search('resume')).not.toContain(name);
  visible = TOOL_CLASSES;
  expect(await search('resume')).toContain(name);
  expect(await search('resume')).not.toContain(name);
});
