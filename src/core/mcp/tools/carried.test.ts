import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createDomainBus } from '../../kernel';
import { carryServer, dropSpareServers, placeServer, type CarriedServer } from '../launch/carried';
import { carryTools, placeTools } from './carried';
import { definition } from './definition';

/** A server and its tools on their way to a host (L15 §5.15, L24b §5.20). */

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

const drop = vi.fn();
const store = () => ({
  ...{ ...t, events: createEventStore(t), domainBus: createDomainBus() },
  locks: { drop, retain: vi.fn() },
});
const server = (more: Partial<CarriedServer> = {}): CarriedServer => ({
  ...{ id: t.ids.next('mcp') as CarriedServer['id'], name: 'studio' },
  ...{ launch: { kind: 'binary', command: '/bin/studio' }, args: ['--fast'], env: [] },
  ...{ pins: { files: [] }, sandbox: false, sandboxHosts: [], runInstallScripts: false },
  ...{ idleStopMs: 600_000, concurrency: 1, callTimeoutMs: 60_000 },
  ...more,
});
const raw = (description = 'Looks') => ({
  ...{ name: 'look', description, inputSchema: { type: 'object' } },
});
const named = (what: object = raw()) => {
  const made = definition(what, { prefix: 'mcp__studio', transport: 'stdio' });
  return { name: made.name, definition: made.json, raised: [] };
};
const put = (one: CarriedServer) => t.db.write((tx) => placeServer(store(), tx, one));
const tools = (id: string, given: Parameters<typeof placeTools>[2]) =>
  t.db.write((tx) => placeTools(tx, id, given, t.clock.now()));
const names = () => t.db.conn.prepare('select name from mcp_servers order by name').pluck().all();

it('L15 §5.15: a host stores what the person approved, and the same bundle changes nothing', () => {
  const env = [{ key: 'KEY', ref: 'secret://sec_01JF0000000000000000000000' }];
  const one = server({ env });
  expect(put(one)).toEqual([]);
  expect(put(one)).toEqual([]);
  expect(carryServer(t.db, one.id)?.server).toEqual(one);
  // Another review of the same server ends the one that is at work.
  expect(put({ ...one, args: ['--slow'] })).toEqual([one.id]);
  const other = server({ args: ['--new'] });
  expect(put(other)).toEqual([one.id]);
  expect(names()).toEqual(['studio']);
});

it('L15 §5.15: a definition in other words or with another name is refused', () => {
  const one = server();
  put(one);
  const good = named();
  expect(tools(one.id, [good])).toBe(true);
  expect(carryTools(t.db, one.id)).toEqual([good]);
  const pretty = JSON.stringify(JSON.parse(good.definition), null, 2);
  for (const bad of [
    { ...good, definition: pretty },
    { ...good, name: 'mcp__studio__other' },
    { ...good, definition: '{' },
    { ...good, definition: '{"name":"look"}' },
  ])
    expect(() => tools(one.id, [bad])).toThrow();
  expect(carryTools(t.db, one.id)).toEqual([good]);
});

it('L15 §5.15: what the server said since the approval still counts after the next bundle', () => {
  const one = server();
  put(one);
  tools(one.id, [named()]);
  t.db.conn.exec("update mcp_tools set state = 'changed'");
  expect(tools(one.id, [named()])).toBe(false);
  expect(carryTools(t.db, one.id)).toEqual([]);
  // The person looked at the new words on the desktop.
  expect(tools(one.id, [named(raw('Looks and tells'))])).toBe(true);
  expect(carryTools(t.db, one.id)).toHaveLength(1);
});

it('L15 §5.15: a host forgets servers that no run needs, before it has too many', () => {
  const all = Array.from({ length: 53 }, (_, i) => server({ name: `s${String(i)}` }));
  for (const one of all) {
    put(one);
    t.clock.advance(1);
  }
  const needed = new Set([all[0]!.id, all[52]!.id]);
  const gone = t.db.write((tx) => dropSpareServers(store(), tx, needed));
  expect(gone).toEqual([all[1]!.id, all[2]!.id, all[3]!.id]);
  expect(names()).toHaveLength(50);
});
