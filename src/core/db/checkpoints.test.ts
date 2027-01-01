import { statSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CHECKPOINT_EVERY_MS, keepCheckpoints } from './checkpoints';
import { checkpointRead } from './checkpoint-read';
import type { ReaderPool } from './reader-pool';
import { migratedTestDb } from './testing';

let t: ReturnType<typeof migratedTestDb>;
let asked: number;
beforeEach(() => {
  t = migratedTestDb();
  asked = 0;
  t.db.write(({ conn }) => conn.exec('create table filler (data blob)'));
});
afterEach(() => t.close());

const fill = (megabytes: number) =>
  t.db.write(({ conn }) => {
    const add = conn.prepare('insert into filler values (zeroblob(1048576))');
    for (let n = 0; n < megabytes; n++) add.run();
  });
const settle = () => new Promise((done) => setImmediate(done));
const keep = () =>
  keepCheckpoints({
    db: t.db,
    clock: t.clock,
    readers: {
      read: ((definition, input) => {
        asked++;
        const conn = new Database(t.db.conn.name, { readonly: true });
        definition.run({ conn, check: () => undefined }, input);
        conn.close();
        return Promise.resolve(undefined);
      }) as ReaderPool['read'],
    },
  });

it('L27 B15: a commit that fills the log does no checkpoint, and a reader does it a little later', async () => {
  const file = () => statSync(t.db.conn.name).size;
  keep();
  const before = file();
  fill(8);
  expect(file()).toBe(before);
  t.clock.advance(CHECKPOINT_EVERY_MS);
  await settle();
  expect(asked).toBe(1);
  expect(file()).toBeGreaterThan(before + 8 * 1024 * 1024);
});

it('R5518: one request serves all writes of its time, and a small log or an idle Core asks for none', async () => {
  keep();
  fill(1);
  t.clock.advance(CHECKPOINT_EVERY_MS);
  await settle();
  expect(asked).toBe(0);
  for (let n = 0; n < 5; n++) fill(2);
  t.clock.advance(CHECKPOINT_EVERY_MS);
  await settle();
  t.clock.advance(60 * CHECKPOINT_EVERY_MS);
  await settle();
  expect(asked).toBe(1);
});

it('R5518: a checkpoint runs beside an open read and a writer', () => {
  fill(8);
  const reader = new Database(t.db.conn.name, { readonly: true });
  reader.exec('begin');
  expect(reader.prepare('select count(*) from filler').pluck().get()).toBe(8);
  fill(1);
  checkpointRead.run({ conn: reader, check: () => undefined }, {});
  expect(reader.prepare('select count(*) from filler').pluck().get()).toBe(8);
  reader.close();
  expect(t.db.conn.prepare('select count(*) from filler').pluck().get()).toBe(9);
});
