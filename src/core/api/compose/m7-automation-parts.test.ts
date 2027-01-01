import { expect, it, onTestFinished } from 'vitest';
import { createEventStore, createKernelMeta, MIGRATIONS } from '../../db';
import { migratedTestDb } from '../../db/testing';
import { createDomainBus, KodaError, seededRandom } from '../../kernel';
import { createStorage } from '../../storage';
import { payloadStore } from './m7-automation-parts';

function storage() {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const meta = createKernelMeta(t);
  t.db.write((tx) => meta.set(tx, 'instance.id', t.ids.ulid()));
  const { blobs } = createStorage({
    ...t,
    meta,
    events: createEventStore(t),
    domainBus: createDomainBus(),
    random: seededRandom(5),
    randomToken: () => t.ids.ulid(),
    appVersion: 'test',
    dataDir: t.dir,
    osTmpDir: t.dir,
    migrations: MIGRATIONS,
    bridge: { call: () => Promise.reject(new KodaError('core.no_host')) },
    restart: { request() {} },
    freeDiskBytes: () => undefined,
    settings: {
      workspaceFolder: () => Promise.resolve(t.dir),
      workspaceFolderSync: () => t.dir,
      backupAuto: () => false,
      backupKeep: () => 1,
      workspaceLimitBytes: () => 2 ** 30,
    },
    vectorBytes: () => ({ memory: 0, knowledge: 0 }),
    agentFolders: () => ({ outputDir: t.dir, restrictToOutputDir: true, extraDirs: [] }),
  });
  return { ...t, blobs };
}

it('L18 §5.7.3: a shared payload stays readable until its last owner lets go of it', async () => {
  const { db, blobs } = storage();
  const payloads = payloadStore(blobs);
  let blobId = '';
  await payloads.put('evt_1', '{"source":"x"}', (_tx, id) => void (blobId = id));
  db.write((tx) => payloads.share(tx, blobId, 'arn_1'));
  // Sharing again after a crash adds no third owner.
  db.write((tx) => payloads.share(tx, blobId, 'arn_1'));
  expect(blobs.info(blobId)?.refs).toBe(2);
  db.write((tx) => payloads.drop(tx, blobId, 'evt_1'));
  expect(await payloads.read(blobId)).toBe('{"source":"x"}');
  db.write((tx) => payloads.drop(tx, blobId, 'arn_1'));
  expect(blobs.info(blobId)?.refs).toBe(0);
  expect(await payloads.read(blobId)).toBeNull();
});
