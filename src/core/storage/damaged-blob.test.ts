import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, expect, it } from 'vitest';
import type { JobSnapshot } from '@koda/contracts/entities/storage';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../api/testing';
import { migratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { tempDir, testKernel } from '../kernel/testing';
import { createBlobStore } from './blob-store';
import { createDiskMonitor } from './disk';
import { createKeyedMutex } from './keyed-mutex';
import { blobPath, storageLayout } from './layout';
import { readZipDirectory } from './zip-read';

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
});
const folder = () => {
  const dir = tempDir();
  ends.push(() => dir.cleanup());
  return dir.path;
};
const hashOf = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');

it(
  'L02 AC 13, §5.10: a damaged file stays out of an export, which is told and still imports',
  { timeout: 60_000 },
  async () => {
    const kernel = testKernel();
    const [data, elsewhere, tmp] = [folder(), folder(), folder()];
    const grants = new Map<string, string>();
    const grant = (path: string) => {
      const token = createHash('sha256').update(path).digest('base64url').slice(0, 22);
      grants.set(token, path);
      return token;
    };
    const boot = (dir: string) => {
      const hostBridge = fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) });
      const t = openTestCore({}, dir, {
        ports: { clock: kernel.clock, ids: kernel.ids, hostBridge },
        storage: {
          restart: { request: () => undefined },
          paths: {
            redeem(token) {
              const path = grants.get(token);
              if (!path) throw new KodaError('path.grant_invalid');
              return { path, kind: 'file' };
            },
          },
          osTmpDir: tmp,
        },
      });
      ends.push(() => t.close());
      return { conn: t.core.db.conn, client: createInProcessClient(t.core) };
    };
    const end = async (client: KodaClient, jobId: string) => {
      kernel.clock.advance(0);
      let last: JobSnapshot | undefined;
      for await (const frame of await client.jobs.watch({ jobId }))
        if (frame.type === 'snapshot') last = frame.value;
      return last;
    };

    const a = boot(data);
    const [whole, damaged, other] = ['a picture', 'a note', 'a film'].map((stored, i) => {
      const hex = hashOf(stored);
      const file = blobPath(storageLayout(data), hex);
      mkdirSync(dirname(file), { recursive: true });
      // The name is the hash of what was stored. The disk gives something else back.
      writeFileSync(file, i === 1 ? 'a n0te' : stored);
      a.conn
        .prepare(
          "insert into blobs (id, size_bytes, mime, created_at) values (?, ?, 'text/plain', 1)",
        )
        .run(`blb_${hex}`, stored.length);
      a.conn
        .prepare("insert into blob_refs values (?, 'attachment', ?, 1)")
        .run(`blb_${hex}`, `msg_01JM0CK000000000000000000${i.toString()}:0`);
      return hex;
    });
    const zip = join(tmp, 'export.zip');
    const { value: exp } = await a.client.storage.export({ destination: grant(zip) });
    expect(await end(a.client, exp.jobId)).toMatchObject({
      status: 'done',
      progress: { phase: 'left_out', done: 1 },
    });
    const names = readZipDirectory(zip).map(({ name }) => name.split('/').at(-1));
    expect(names).toEqual(expect.arrayContaining([whole, other]));
    expect(names).not.toContain(damaged);
    const statusOf = a.conn.prepare('select status from blobs where id = ?').pluck();
    expect([whole, damaged].map((hex) => statusOf.get(`blb_${String(hex)}`))).toEqual([
      'ok',
      'corrupt',
    ]);

    const b = boot(elsewhere);
    const { value: inspected } = await b.client.storage.inspectImport({ archive: grant(zip) });
    const { value } = await b.client.storage.import({
      ...{ archiveId: inspected.archiveId, confirm: 'replace' as const },
    });
    expect(await end(b.client, value.jobId)).toMatchObject({ status: 'done' });
  },
);

it.each([
  ['that is known to be damaged', 'corrupt'],
  ['whose damage nobody has seen', 'ok'],
])('L02 §4.1: an import puts the right bytes in the place of a file %s', async (_, known) => {
  const t = migratedTestDb();
  ends.push(() => t.close());
  const layout = storageLayout(t.dir);
  const disk = createDiskMonitor({ dataDir: t.dir, freeDiskBytes: () => undefined });
  const blobs = createBlobStore({ ...t, layout, mutex: createKeyedMutex(), disk });
  const good = new TextEncoder().encode('the picture of the person');
  const { id } = await blobs.put(good, { kind: 'upload', id: 'u1' });
  const path = blobPath(layout, id.slice(4));
  writeFileSync(path, 'bit rot');
  if (known === 'corrupt') expect(await blobs.verify(id)).toBe('corrupt');
  expect(blobs.info(id)?.status).toBe(known);
  await blobs.putFile(Readable.from([good]), id);
  expect(`blb_${hashOf(readFileSync(path))}`).toBe(id);
});
