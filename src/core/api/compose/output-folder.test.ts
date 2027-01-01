import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { fakeOsUser } from '../testing';
import { createOutputFolders } from './output-folder';

const AGENT = `agt_${'1'.padStart(26, '0')}` as const;
let t: MigratedTestDb;
let home: string;
let folders: ReturnType<typeof createOutputFolders>;
const told = () =>
  t.db.conn.prepare("select payload from events where name like 'agent.output%'").pluck().all();
const unavailable = expect.objectContaining({ code: 'storage.dir_unavailable' }) as unknown;

beforeEach(() => {
  t = migratedTestDb();
  home = join(t.dir, 'home');
  mkdirSync(home);
  folders = createOutputFolders({
    db: t.db,
    events: createEventStore(t),
    feed: t.feed,
    ports: { osUser: fakeOsUser({ homeDir: home }) },
  } as never);
});
afterEach(() => {
  t.close();
});

it('L10 §6: a folder that is gone is made again when its parent is there', () => {
  const disk = join(t.dir, 'disk');
  mkdirSync(disk);
  folders.open(AGENT, join(disk, 'ada'), join(disk, 'ada', 'external', 'x'));
  expect(existsSync(join(disk, 'ada', 'external', 'x'))).toBe(true);
  const own = join(home, 'Koda', 'agents', 'ada');
  folders.open(AGENT, own, own);
  expect(existsSync(own)).toBe(true);
  expect(told()).toEqual([]);
});

it('L10 §6: a volume that is away fails the run and is told once until it is back', () => {
  const disk = join(t.dir, 'disk');
  const open = () => folders.open(AGENT, join(disk, 'ada'), join(disk, 'ada'));
  expect(open).toThrow(unavailable);
  expect(open).toThrow(unavailable);
  expect(existsSync(disk)).toBe(false);
  expect(told()).toEqual([JSON.stringify({ agentId: AGENT })]);
  mkdirSync(disk);
  open();
  rmSync(disk, { recursive: true });
  expect(open).toThrow(unavailable);
  expect(told()).toHaveLength(2);
});
