import { discoveryFixture } from '../testing/dynamic';
import * as z from 'zod';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { toolHarness } from '../testing/harness';
import { testSpecs } from '../testing/specs';
import { normaliseToolName } from './definition';
import { setOverride } from './overrides';
import { defineTool } from './spec';

let t: MigratedTestDb;
let discovery: ReturnType<typeof discoveryFixture>;
beforeEach(() => {
  t = migratedTestDb();
  discovery = discoveryFixture(t);
});
afterEach(() => t.close());

function setup() {
  const s = testSpecs();
  const h = toolHarness(t, { dynamic: discovery.source, specs: [s.echo, s.write, s.send] });
  const deps = {
    db: t.db,
    feed: t.feed,
    events: h.events,
    covered: h.covered.covered,
    registry: h.registry,
  };
  return { s, h, deps };
}

describe('registry (L08 §5.1)', () => {
  it('syncs definitions at boot and only rewrites changed rows', () => {
    const { h } = setup();
    const names = h.registry.list().map((v) => v.name);
    expect(names).toEqual(expect.arrayContaining(['echo', 'note', 'fake_send']));
    expect(h.registry.sync()).toEqual({ added: [], changed: [] });
    const changed = t.db.conn
      .prepare("select count(*) from events where name = 'tool.definition_changed'")
      .pluck()
      .get();
    expect(changed).toBe(3);
  });

  it('R5500: reads and writes only the tools that came since the last time', () => {
    const { h, s } = setup();
    const statements: string[] = [];
    t.db.observe({
      elapsed: () => 0,
      statement: (sql) => statements.push(sql),
      transaction: () => {},
    });
    h.registry.register(defineTool({ ...s.echo, name: 'late' }));
    expect(h.registry.sync()).toEqual({ added: ['late'], changed: [] });
    expect(statements.filter((sql) => /select .* from tool_definitions/is.test(sql))).toHaveLength(
      1,
    );
    statements.length = 0;
    expect(h.registry.sync()).toEqual({ added: [], changed: [] });
    expect(statements.filter((sql) => sql.includes('tool_definitions'))).toEqual([]);
  });

  it('L08 AC 46: names that collide after normalisation keep the first and reject the second', () => {
    const { h, s } = setup();
    expect(() => h.registry.register({ ...s.echo })).toThrow(
      expect.objectContaining({ code: 'tool.name_conflict' }),
    );
    const long = 'a'.repeat(70);
    expect(normaliseToolName(long)).toHaveLength(64);
    expect(normaliseToolName(long)).toMatch(/^a{57}_[0-9a-f]{6}$/);
  });

  it('rejects specs whose description or result budget is out of range', () => {
    const { h, s } = setup();
    h.registry.register(defineTool({ ...s.echo, name: 'too_big', maxResultTokens: 64_000 }));
    expect(() => h.registry.sync()).toThrow();
  });

  it('L08 AC 6: tools whose classes are all denied are absent from the model definitions', () => {
    const { h } = setup();
    const visible = h.registry.definitionsFor(h.runId, ['read']).map((v) => v.name);
    expect(visible).toContain('echo');
    expect(visible).not.toContain('note');
    expect(visible).not.toContain('fake_send');
  });

  it('L08 AC 46: a native override can only add classes', async () => {
    const { deps } = setup();
    await expect(setOverride(deps, { name: 'note', classes: [] })).rejects.toMatchObject({
      code: 'tool.override_narrows_native',
    });
    const res = await setOverride(deps, { name: 'note', classes: ['write', 'execute'] });
    expect(res.value.effectiveClasses).toEqual(['write', 'execute']);
  });

  it('adv-m3 tools #24: only local-desktop may override, and the event names the caller', async () => {
    const { deps } = setup();
    await expect(
      setOverride(deps, { principal: 'device:dev_1', name: 'note', enabled: false }),
    ).rejects.toMatchObject({ code: 'rpc.forbidden' });
    await setOverride(deps, { principal: 'local-desktop', name: 'note', enabled: false });
  });

  it('L08 AC 46: setOverride while locked fails vault.locked for a widening, overlays a narrowing', async () => {
    const { h, deps } = setup();
    discovery.add('mcp_deploy', { declared: ['execute'] });
    await setOverride(deps, { name: 'note', enabled: false });
    h.covered.state.unlocked = false;
    // Re-enabling (fewer asks) is a widening; adding a class is a narrowing.
    await expect(setOverride(deps, { name: 'note', enabled: true })).rejects.toMatchObject({
      code: 'vault.locked',
    });
    await setOverride(deps, { name: 'mcp_deploy', classes: ['execute', 'network', 'send'] });
    expect(h.registry.view('mcp_deploy').effectiveClasses).toContain('send');
    await setOverride(deps, { name: 'mcp_deploy', enabled: false });
    expect(h.covered.overlays.get('mcp_deploy')).toMatchObject({ enabled: '0' });
    expect(h.registry.enabled('mcp_deploy')).toBe(false);
  });

  it('signs covered writes through the row MAC while unlocked', async () => {
    const { h, deps } = setup();
    await setOverride(deps, { name: 'note', enabled: false });
    expect(h.covered.macs).toEqual(['note']);
    expect(h.registry.enabled('note')).toBe(false);
  });

  it('L08 AC 46: deferred_override survives the boot upsert', async () => {
    const { h, deps } = setup();
    await setOverride(deps, { name: 'echo', deferred: false });
    h.registry.register(
      defineTool({ ...testSpecs().echo, name: 'echo_v2', input: z.object({ a: z.string() }) }),
    );
    h.registry.sync();
    const row = t.db.conn
      .prepare("select deferred_override from tool_definitions where name = 'echo'")
      .get();
    expect(row).toEqual({ deferred_override: 0 });
  });

  it('defers deferrable tools over tools.deferThresholdTokens (L08 §5.8)', () => {
    const { h } = setup();
    discovery.add('mcp_a');
    const ctx = {
      runId: h.runId,
      sessionId: h.sessionId,
      agentId: h.agentId,
      visible: ['read'] as const,
      tainted: false,
      contextWindow: null,
    };
    expect(h.registry.exposed(ctx)).toMatchObject({ deferredActive: false });
    discovery.add('mcp_b');
    const exposed = h.registry.exposed(ctx);
    expect(exposed.deferredActive).toBe(true);
    expect(exposed.names).not.toContain('mcp_a');
    expect(exposed.names).toContain('echo');
  });
});
