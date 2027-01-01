import { afterEach, beforeEach, expect, it } from 'vitest';
import type { LinkFile } from '@koda/contracts/link/shared';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../db/testing';
import { testUpload } from './test-upload';
import { accessible, addMessage, fakeVoice } from './test-message';
import { createBlobAccess } from './blobs';
import { createAttachments } from './attachments';
import { createMirroredFiles } from './mirrored';

let t: MigratedTestDb;
let u: ReturnType<typeof testUpload>;
let files: ReturnType<typeof createMirroredFiles>;
let att: ReturnType<typeof createAttachments>;
let voice: ReturnType<typeof fakeVoice>;
let messageId: string;
const RUNS = ['run_01J0000000000000000000000A', 'run_01J0000000000000000000000B'];
const FAR = `blb_${'a'.repeat(64)}`;

beforeEach(() => {
  t = migratedTestDb();
  u = testUpload(t);
  messageId = addMessage(u, seedSession(t.db, t.ids));
  voice = fakeVoice(u, t.logger);
  files = createMirroredFiles(u.deps, u.api.claims);
  att = createAttachments(u.deps, u.api.claims, createBlobAccess(u.deps, accessible), {
    visibility: accessible,
    provider: voice.provider,
    appendTranscript() {},
    truncate: (text) => ({ text, truncated: false }),
  });
});
afterEach(async () => {
  voice.close();
  await u.close();
  t.close();
});

const HOST = 'hst_01J0000000000000000000000A';
const sessionOf = () =>
  String(t.db.conn.prepare('select session_id from messages where id = ?').pluck().get(messageId));
/** The message is one of a host. */
function onHost(hostId = HOST): void {
  const { conn } = t.db;
  conn.pragma('foreign_keys = off');
  conn.prepare('update sessions set host_id = ? where id = ?').run(hostId, sessionOf());
  conn.pragma('foreign_keys = on');
}
const refs = (blobId: string) => u.deps.blobs.info(blobId)?.refs;
const blobs = () => t.db.conn.prepare('select * from blobs order by id').all();
const far = (blobId = FAR): LinkFile =>
  ({ blobId, name: 'plan.pdf', mime: 'application/pdf', sizeBytes: 9 }) as LinkFile;

it('L24b §5.25: a file belongs to the runs that carry it until its message comes back', async () => {
  const { uploadId, blobId } = await u.put(Buffer.from('identical'));
  const held = t.db.write((tx) => files.hold(tx, 'local-desktop', RUNS, [{ uploadId }]));
  expect(held).toMatchObject([{ blobId, name: 'file.txt', sizeBytes: 9 }]);
  expect(refs(blobId)).toBe(2);
  // The upload is used up: nobody else can send it.
  expect(() => t.db.write((tx) => files.hold(tx, 'local-desktop', RUNS, [{ uploadId }]))).toThrow();

  t.db.write((tx) => {
    files.bind(tx, messageId, held);
    for (const run of RUNS) files.drop(tx, run);
  });
  expect(refs(blobId)).toBe(1);
  expect(att.list(messageId)).toMatchObject([{ blobId, name: 'file.txt' }]);
  expect(files.of(messageId)).toEqual(held);
});

it('L24b AC 72: a file that is not here waits for its bytes, and no row says that it is here', async () => {
  const before = blobs();
  t.db.write((tx) => files.bind(tx, messageId, [far()]));
  expect(blobs()).toEqual(before);
  expect(att.list(messageId)).toMatchObject([{ blobId: FAR, name: 'plan.pdf', sizeBytes: 9 }]);
  expect(files.of(messageId)).toEqual([far()]);
  expect(t.db.write((tx) => files.arrived(tx, HOST, `blb_${'b'.repeat(64)}`))).toEqual([]);
});

it('L24b AC 72: bytes that arrive belong to every message that waited for them', async () => {
  const { uploadId, blobId } = await u.put(Buffer.from('the plan'));
  // The first message names them before they are here.
  const file = far(blobId);
  t.db.conn
    .prepare('insert into mirror_blobs(message_id, blob_id, ord, file_json) values (?, ?, 0, ?)')
    .run(messageId, blobId, JSON.stringify(file));
  onHost();
  // Another host that has the same bytes says nothing about this one.
  expect(t.db.write((tx) => files.arrived(tx, 'hst_other', blobId))).toEqual([]);
  expect(t.db.write((tx) => files.arrived(tx, HOST, blobId))).toEqual([messageId]);
  expect(t.db.conn.prepare('select count(*) from mirror_blobs').pluck().get()).toBe(0);
  expect(att.list(messageId)).toMatchObject([{ blobId, name: 'plan.pdf' }]);
  expect(uploadId).toBeTruthy();
});

it('a deleted message lets go of the files that still wait', () => {
  t.db.write((tx) => files.bind(tx, messageId, [far()]));
  t.db.write((tx) => att.release(tx, messageId));
  expect(files.of(messageId)).toEqual([]);
  expect(att.list(messageId)).toEqual([]);
});

it("L24b AC 33: a file that a host only names is not the message's, though its bytes are here", async () => {
  const { blobId } = await u.put(Buffer.from('private'));
  const before = refs(blobId);
  onHost();
  t.db.write((tx) => files.copied(tx, sessionOf(), messageId, [far(blobId)]));
  expect(files.holds(sessionOf(), blobId)).toBe(false);
  expect(files.shows(messageId, blobId)).toBe(false);
  // It is shown by its name, and a run that goes with the message does not take it along.
  expect(files.of(messageId)).toEqual([far(blobId)]);
  t.db.write((tx) => files.keep(tx, RUNS, [far(blobId)]));
  expect(refs(blobId)).toBe(before);

  // The host has it, so it may have it.
  t.db.write((tx) => files.arrived(tx, HOST, blobId));
  expect(files.holds(sessionOf(), blobId)).toBe(true);
  expect(files.shows(messageId, blobId)).toBe(true);
  // What the log tells once more changes nothing.
  t.db.write((tx) => files.copied(tx, sessionOf(), messageId, [far(blobId)]));
  expect(files.of(messageId)).toEqual([far(blobId)]);
});
