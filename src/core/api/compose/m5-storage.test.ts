import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { createStorage } from '../../storage';
import { createKernelMeta, createEventStore, MIGRATIONS } from '../../db';
import { seededRandom } from '../../kernel';
import { fakeHostBridge } from '../testing';
import { createMcpLocks } from './m5-storage';

it('L15 AC 1: private locks survive duplicate adoption and release only on committed removal', async ({
  onTestFinished,
}) => {
  const { t, blobs, locks, close } = fixture();
  onTestFinished(close);
  const bytes = Buffer.from('reviewed');
  const id = await locks.put(bytes, 'mcp_one');
  expect(blobs.info(id)?.refs).toBe(0);
  await expect(locks.get(id)).rejects.toMatchObject({ code: 'mcp.install_failed' });
  const adopt = () =>
    t.db.write((tx) => {
      tx.conn
        .prepare(
          `INSERT INTO mcp_servers(id,name,transport,launch_kind,lock_blob_id,config_hash,created_at,updated_at)
  VALUES('mcp_one','tools','stdio','npm',?,lower(hex(zeroblob(32))),1,1)`,
        )
        .run(id);
      locks.retain(tx, id, 'mcp_one');
    });
  adopt();
  expect(await locks.put(bytes, 'mcp_one')).toBe(id);
  expect(await locks.put(bytes, 'mcp_two')).toBe(id);
  t.db.write((tx) => {
    locks.retain(tx, id, 'mcp_one');
    locks.drop(tx, id, 'mcp_two');
  });
  expect(blobs.info(id)?.refs).toBe(1);
  expect(() =>
    t.db.write((tx) => {
      locks.drop(tx, id, 'mcp_one');
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(await locks.get(id)).toEqual(bytes);
  writeFileSync(blobs.pathOf(id), 'tampered');
  await expect(locks.get(id)).rejects.toMatchObject({ code: 'mcp.install_failed' });
  t.db.write((tx) => {
    tx.conn.prepare('DELETE FROM mcp_servers').run();
    locks.drop(tx, id, 'mcp_one');
  });
  expect(blobs.info(id)?.refs).toBe(0);
});

it('L15 AC 1: rollback cannot publish provisional bytes and other blob owners confer no access', async ({
  onTestFinished,
}) => {
  const { t, blobs, locks, close } = fixture();
  onTestFinished(close);
  const bytes = Buffer.from('fixture');
  const id = await locks.put(bytes, 'mcp_first');
  expect(() =>
    t.db.write((tx) => {
      locks.retain(tx, id, 'mcp_first');
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(blobs.info(id)?.refs).toBe(0);
  await blobs.put(bytes, { kind: 'upload', id: 'upl_1' });
  await expect(locks.get(id)).rejects.toMatchObject({ code: 'mcp.install_failed' });
  expect(blobs.info(id)?.refs).toBe(1);
});

function fixture() {
  const t = migratedTestDb();
  const meta = createKernelMeta(t);
  t.db.write((tx) => meta.set(tx, 'instance.id', t.ids.ulid()));
  const storage = createStorage({
    ...t,
    meta,
    events: createEventStore(t),
    dataDir: t.dir,
    appVersion: 'test',
    random: seededRandom(3),
    randomToken: () => t.ids.ulid(),
    osTmpDir: t.dir,
    freeDiskBytes: () => undefined,
    migrations: MIGRATIONS,
    bridge: fakeHostBridge({}),
    settings: { backupAuto: () => false, backupKeep: () => 1, workspaceFolder: async () => t.dir },
    restart: { request() {} },
  });
  storage.boot({ uncleanShutdown: false, safeMode: true });
  const { blobs } = storage;
  return {
    t,
    blobs,
    locks: createMcpLocks(t.db, blobs),
    async close() {
      await storage.stop();
      t.close();
    },
  };
}
