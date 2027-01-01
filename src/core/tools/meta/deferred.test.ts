import { expect, it, vi, afterEach, beforeEach } from 'vitest';
import { TOOL_CLASSES } from '@koda/contracts/entities/tool';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { discoveryFixture } from '../testing/dynamic';
import { toolHarness, type ToolHarness } from '../testing/harness';
import { sessionTools } from './deferred';
import { testSpecs } from '../testing/specs';
import { seedRun } from '../testing/run';
import { loadTools, toolSearchTool } from './tool-search';

let t: MigratedTestDb;
let discovery: ReturnType<typeof discoveryFixture>;
let h: ToolHarness;
beforeEach(() => {
  t = migratedTestDb();
  discovery = discoveryFixture(t);
  h = toolHarness(t, { dynamic: discovery.source });
  h.registry.register(
    toolSearchTool({ db: t.db, registry: h.registry, log: h.session.log, clock: t.clock }),
  );
  h.registry.sync();
});
afterEach(() => t.close());
const ctx = () => ({
  agentId: h.agentId,
  sessionId: h.sessionId,
  runId: '',
  tainted: false,
  visible: TOOL_CLASSES,
  contextWindow: null,
});
const usage = () => sessionTools({ db: t.db, registry: h.registry, settings: h.settings }, h);

it('L08 AC 16 preserves loaded order and applies the current threshold, overrides and revocation', () => {
  for (const name of ['alpha', 'beta', 'gamma', 'delta'])
    discovery.add(name, { tokenEstimate: 100 });
  t.db.write((tx) => loadTools(tx, h.sessionId, ['gamma'], 1));
  t.db.write((tx) => loadTools(tx, h.sessionId, ['alpha'], 2));
  h.settings.set('tools.deferThresholdTokens', 400, 'local-desktop');
  expect(h.registry.exposed(ctx()).deferredActive).toBe(false);
  expect(usage()).toEqual({ loaded: ['gamma', 'alpha'], deferred: [] });
  h.settings.set('tools.deferThresholdTokens', 0, 'local-desktop');
  t.db.conn.prepare("update tool_definitions set deferred_override=0 where name='beta'").run();
  expect(h.registry.exposed(ctx())).toEqual({
    names: ['beta', 'tool_search', 'gamma', 'alpha'],
    deferredActive: true,
  });
  expect(usage()).toEqual({
    loaded: ['gamma', 'alpha'],
    deferred: [{ id: 'integrations', tokens: 100, count: 1 }],
  });
  h.covered.overlays.set('gamma', { enabled: '0' });
  expect(usage().loaded).toEqual(['alpha']);
});

it('L08 AC 6 rechecks covered revocation and the live class set for every listing', () => {
  const checked: string[] = [];
  let revoked = false;
  discovery.add('remote', { declared: ['delete'], defaults: ['execute'] });
  t.db.conn.prepare(`update tool_definitions set classes='["read"]' where name='remote'`).run();
  h.covered.covered.effective = (row) => {
    if (row.name === 'remote') {
      checked.push(row.classes);
      if (revoked) return null;
    }
    return { classesOverride: row.classes_override, enabled: row.enabled };
  };
  const discover = () => h.registry.discover(ctx()).map((d) => d.name);
  expect(discover()).toContain('remote');
  revoked = true;
  expect(discover()).not.toContain('remote');
  expect(checked.map((raw) => JSON.parse(raw))).toEqual([
    expect.arrayContaining(['delete', 'execute']),
    expect.arrayContaining(['delete', 'execute']),
  ]);
});

it('L08 AC 16 computes session deferral from one authorized projection', () => {
  const seen = vi.spyOn(discovery.source, 'list');

  discovery.add('remote', { tokenEstimate: 42000 });
  expect(usage().deferred).toContainEqual({ id: 'integrations', tokens: 42000, count: 1 });
  expect(seen).toHaveBeenCalledTimes(1);
  seen.mockReturnValue([]);
  expect(usage()).toEqual({ loaded: [], deferred: [] });
  expect(seen).toHaveBeenCalledTimes(2);
});

it('L08 AC 16 separates nested discovery, session loads and changed descriptions across agents', async () => {
  const other = seedRun(t);
  discovery.add('remote', { description: 'original' });
  const row = discovery.source.lookup('remote');
  if (!row) throw new Error('Expected seeded tool');
  discovery.source.list = (scope) => {
    if (scope?.agentId === other.agentId) return [{ ...row, description: 'restricted' }];
    const nested = h.registry.discover({ ...ctx(), ...other });
    expect(nested.find((v) => v.name === 'remote')?.description).toBe('restricted');
    return [row];
  };
  const search = async (query: string, foreign = false) => {
    const call = h.call('tool_search', { query });
    const result = await h.pipeline.run(
      foreign ? { ...call, ...other } : call,
      new AbortController().signal,
    );
    expect(result.status).toBe('done');
    return result.modelResult;
  };
  expect(await search('restricted', true)).toContain('restricted');
  expect(await search('restricted')).not.toContain('remote');
  expect(usage().loaded).toEqual([]);
  expect(await search('original')).toContain('original');
  expect(await search('original', true)).not.toContain('remote');
});

it('L08 AC 6 and L08 AC 16 keep hidden documents out of BM25 statistics for visible native tools', async () => {
  for (const [name, description] of [
    ['alpha', 'café'],
    ['bravo', 'mocha'],
  ] as const) {
    h.registry.register({ ...testSpecs().echo, name, description, deferred: true });
  }
  h.registry.sync();
  for (let i = 0; i < 6; i++) discovery.add('hidden_' + i, { description: 'café' });
  discovery.source.list = () => [];
  const find = () =>
    h.pipeline.run(
      h.call('tool_search', { query: 'caf mocha', limit: 1 }),
      new AbortController().signal,
    );
  const result = await find();
  expect(result.status).toBe('done');
  expect(result.modelResult).toContain('alpha');
  expect(result.modelResult).not.toContain('bravo');
  expect((await find()).modelResult).toContain('bravo');
});

it('L08 AC 16 runs native availability after reading the session owner, threshold and loaded names', () => {
  discovery.add('remote', { tokenEstimate: 42000 });
  const available = vi.fn(() => {
    expect(t.db.conn.inTransaction).toBe(false);
    t.db.write((tx) => loadTools(tx, h.sessionId, ['remote'], 1));
    h.settings.set('tools.deferThresholdTokens', 50000, 'local-desktop');
    return false;
  });
  h.registry.register({ ...testSpecs().echo, name: 'hidden', available, deferred: true });
  h.registry.sync();
  expect(usage()).toEqual({
    loaded: [],
    deferred: [{ id: 'integrations', count: 1, tokens: 42000 }],
  });
  expect(available).toHaveBeenCalledOnce();
  expect(usage()).toEqual({ loaded: ['remote'], deferred: [] });
});
