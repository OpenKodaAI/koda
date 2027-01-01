import { CHUNK_BYTES } from '@koda/contracts/entities/uploads';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { createEventStore, createKernelMeta, MIGRATIONS, type Db, type ChangeFeed } from '../db';
import { KodaError, seededRandom, type FakeClock, type IdGenerator, type Logger } from '../kernel';
import { createStorage, createKeyedMutex, readValidatedZip } from '../storage';
import type { ContextCaller } from '@koda/contracts/rpc/context-service';
import { createMediaWorker } from './media';
import { createIntake } from './intake';
import type { UploadResources } from './resources';

export const desktop: ContextCaller = { principal: 'local-desktop', clientId: 'desktop' };
export const device: ContextCaller = { principal: 'device:test', clientId: 'remote' };
export const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function testUpload(t: {
  db: Db;
  dir: string;
  clock: FakeClock;
  logger: Logger;
  feed: ChangeFeed;
  ids: IdGenerator;
}) {
  const meta = createKernelMeta(t);
  t.db.write((tx) => meta.set(tx, 'instance.id', t.ids.ulid()));
  const storage = createStorage({
    ...t,
    meta,
    events: createEventStore(t),
    dataDir: t.dir,
    appVersion: 'test',
    random: seededRandom(23),
    randomToken: () => t.ids.ulid(),
    osTmpDir: t.dir,
    freeDiskBytes: () => 10_000_000_000,
    migrations: MIGRATIONS,
    bridge: {
      call: async () => {
        throw new Error();
      },
    },
    settings: { backupAuto: () => false, backupKeep: () => 1, workspaceFolder: async () => t.dir },
    restart: { request() {} },
  });
  storage.boot({ uncleanShutdown: false, safeMode: true });
  const selections = new Map<string, string>();
  let reserved = 0;
  const deps: UploadResources = {
    ...t,
    dataDir: t.dir,
    blobs: storage.blobs,
    media: createMediaWorker(t),
    mutex: createKeyedMutex(),
    paths: {
      redeem(token, clientId) {
        const path = selections.get(token);
        if (!path || clientId !== desktop.clientId) throw new KodaError('path.grant_invalid');
        selections.delete(token);
        return { kind: 'file', path };
      },
    },
    readZip: readValidatedZip,
    withUploadDir: async (path, fn) => fn(await realpath(path)),
    async openFile(path, write) {
      const real = await realpath(path);
      const before = await lstat(path);
      if (real !== path || !before.isFile()) throw new KodaError('upload.grant_invalid');
      const fh = await open(
        path,
        (write ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NOFOLLOW,
      );
      return { fh, real, stat: await fh.stat() };
    },
    quota: {
      async ensureMeasured() {},
      assertQuota() {},
      reserve() {
        return { release() {} };
      },
      reserveWorkspace(bytes) {
        reserved += bytes;
        return {
          release() {
            reserved -= bytes;
          },
        };
      },
      applyDelta() {},
    },
  };
  let api = createIntake(deps);
  return {
    deps,
    storage,
    selections,
    get api() {
      return api;
    },
    reserved: () => reserved,
    async put(
      bytes: Uint8Array,
      name = 'file.txt',
      caller: ContextCaller = desktop,
      meta?: { waveform: number[] },
    ) {
      const {
        value: { uploadId },
      } = await api.uploads.begin(
        { name, size: bytes.byteLength, ...(meta ? { meta } : {}) },
        caller,
      );
      for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_BYTES)
        await api.uploads.append(
          {
            uploadId,
            offset,
            bytes: Buffer.from(bytes.subarray(offset, offset + CHUNK_BYTES)).toString('base64'),
          },
          caller,
        );
      return (await api.uploads.commit({ uploadId, sha256: hashOf(bytes) }, caller)).value;
    },
    async restart() {
      api.close();
      storage.boot({ uncleanShutdown: false, safeMode: true });
      api = createIntake(deps);
      await api.recover();
    },
    async close() {
      api.close();
      await deps.media.close();
      storage.stop();
    },
  };
}
