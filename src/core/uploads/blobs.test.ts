import { writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, it, expect } from 'vitest';
import sharp from 'sharp';
import { seedImageRead } from '../../../test/fixtures/tool-image';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../db/testing';
import { testUpload, device, desktop } from './test-upload';
import { createBlobAccess } from './blobs';
import { DAY } from './receipts';

let t: MigratedTestDb;
let u: ReturnType<typeof testUpload>;
let service: ReturnType<typeof createBlobAccess>;
let visible: boolean;

beforeEach(() => {
  t = migratedTestDb();
  u = testUpload(t);
  visible = false;
  service = createBlobAccess(u.deps, {
    conversation: () => visible,
    agent: () => visible,
    skill: () => visible,
    template: () => visible,
  });
});
afterEach(async () => {
  await u.close();
  t.close();
});

function message() {
  const { agentId, sessionId, conversationId } = seedSession(t.db, t.ids);
  const id = t.ids.next('msg');
  t.db.conn
    .prepare(
      `insert into messages(id,conversation_id,session_id,ord,author_kind,status,blocks,first_seq,last_seq,created_at,updated_at)
 values(?,?,?,1,'user','complete','[]',1,1,0,0)`,
    )
    .run(id, conversationId, sessionId);
  return { id, agentId };
}

function artifact(id: string, agentId: string, blobId: string) {
  t.db.conn
    .prepare(
      `insert into artifacts(id,agent_id,title,path,type,kind,source,extension,size_bytes,content_hash,mtime_ms,state_changed_at,created_at,updated_at)
 values(?,?,'note',?,'code','code','plain','txt',7,hex(zeroblob(32)),0,0,0,0)`,
    )
    .run(id, agentId, '/' + id);
  t.db.conn
    .prepare(
      `insert into artifact_versions(artifact_id,version,blob_id,size_bytes,content_hash,author,created_at)
 values(?,1,?,7,hex(zeroblob(32)),'user',0)`,
    )
    .run(id, blobId);
}

it('L14 AC 2 repairs an artifact reference, drops the dead message reference and preserves an unknown kind', async () => {
  const { agentId } = message();
  const id = t.ids.next('art');
  const { id: blobId } = await u.deps.blobs.put(Buffer.from('example'), {
    kind: 'attachment',
    id: 'missing:0',
  });
  artifact(id, agentId, blobId);
  t.db.conn.prepare("insert into blob_refs values(?,'future_kind','keep',0)").run(blobId);
  await service.reconcile();
  expect(
    t.db.conn
      .prepare('SELECT owner_kind,owner_id FROM blob_refs WHERE blob_id=? ORDER BY owner_kind')
      .all(blobId),
  ).toEqual([
    { owner_kind: 'artifact_version', owner_id: id + ':1' },
    { owner_kind: 'future_kind', owner_id: 'keep' },
  ]);
  visible = true;
  await expect(service.blobs.url({ blobId }, device)).resolves.toEqual({
    url: 'koda-blob://' + blobId,
  });
  t.db.conn.prepare("UPDATE artifacts SET state='deleted'").run();
  await expect(service.blobs.url({ blobId }, device)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
});
it('L14 AC 29 requires a visible owner on every URL and range, including across awaits', async () => {
  const { id } = message();
  const { id: blobId } = await u.deps.blobs.put(Buffer.from('abc'), {
    kind: 'tool_result',
    id: 'tool',
  });
  await expect(service.blobs.url({ blobId }, desktop)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  const take = () => service.blobs.read({ blobId, offset: 1, length: 10 }, device);
  const url = () => service.blobs.url({ blobId }, device);
  await expect(url()).rejects.toMatchObject({ code: 'blob.forbidden' });
  await expect(take()).rejects.toMatchObject({ code: 'blob.forbidden' });
  t.db.conn
    .prepare(
      'INSERT INTO message_attachments(message_id,ord,blob_id,name,mime,size_bytes) VALUES(?,0,?,?,?,3)',
    )
    .run(id, blobId, 'a', 'text/plain');
  await service.reconcile();
  const resolve = () => service.resolve({ id: blobId });
  await expect(resolve()).resolves.toBeNull();
  await expect(url()).rejects.toMatchObject({ code: 'blob.forbidden' });
  await expect(take()).rejects.toMatchObject({ code: 'blob.forbidden' });
  visible = true;
  await expect(resolve()).resolves.toMatchObject({ size: 3 });
  await expect(take()).resolves.toMatchObject({ bytes: 'YmM=', totalBytes: 3 });
  await expect(url()).resolves.toEqual({ url: 'koda-blob://' + blobId });
  await expect(service.blobs.read({ blobId, offset: 3, length: 1 }, device)).rejects.toMatchObject({
    code: 'blob.range_invalid',
  });
  const open = u.deps.openFile;
  u.deps.openFile = async (path, write) => {
    const file = await open(path, write);
    visible = false;
    return file;
  };
  await expect(take()).rejects.toMatchObject({ code: 'blob.forbidden' });
  visible = true;
  await expect(resolve()).resolves.toBeNull();
});
it('rechecks source receipts for cached variants and refuses a detached or cyclic derivative', async () => {
  const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  const { blobId, uploadId } = await u.put(photo, 'a.png', device);
  const params = { blobId, derivative: 'thumbnail' as const };
  await expect(service.blobs.url(params, device)).resolves.toEqual({
    url: 'koda-blob://' + blobId + '?derivative=thumbnail',
  });
  const thumb = await service.blobs.read({ ...params, offset: 0, length: 262144 }, device);
  expect((await sharp(Buffer.from(thumb.bytes, 'base64')).metadata()).width).toBe(320);
  const variant = t.db.conn
    .prepare('SELECT blob_id FROM blob_derivatives WHERE source_blob_id=?')
    .pluck()
    .get(blobId) as string;
  expect((await service.resolve({ id: blobId, derivative: 'thumbnail' }))?.path).toBe(
    u.deps.blobs.pathOf(variant),
  );
  await u.api.uploads.cancel({ uploadId }, device);
  await expect(service.blobs.url({ blobId: variant }, device)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  expect(await service.resolve({ id: variant })).toBeNull();
  t.db.conn
    .prepare(
      "INSERT INTO blob_derivatives(source_blob_id,kind,params,blob_id) VALUES(?,'model-image','x',?)",
    )
    .run(variant, blobId);
  await service.reconcile();
  await expect(service.blobs.url({ blobId: variant }, device)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  expect(await service.resolve({ id: variant })).toBeNull();
  t.clock.advance(30 * DAY);
  await service.expire();
  expect(t.db.conn.prepare('SELECT count(*) FROM blob_derivatives').pluck().get()).toBe(0);
});
it('bounds internal streams and refuses byte ranges past the cap', async () => {
  const owner = { kind: 'tool_result' as const, id: 't' };
  await expect(
    service.streams.putStream(Readable.from(['ab', 'cd']), { maxBytes: 3, owner }),
  ).rejects.toMatchObject({ code: 'upload.too_large' });
  const { blobId } = await service.streams.putStream(Readable.from('abc'), { owner, maxBytes: 3 });
  const chunks: Buffer[] = [];
  for await (const chunk of service.streams.getStream(blobId)) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe('abc');
  await expect(
    service.blobs.read({ blobId, offset: 0, length: 262145 }, desktop),
  ).rejects.toMatchObject({ code: 'blob.range_invalid' });
});

it('does not serve stale derivative bytes by direct id before the expiry job runs', async () => {
  const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  const { blobId } = await u.put(photo, 'photo.png', device);
  const id = await service.derivatives.image(blobId, 'thumbnail', () =>
    service.authorize(device.principal, blobId),
  );
  await expect(service.blobs.url({ blobId: id }, device)).resolves.toEqual({
    url: 'koda-blob://' + id,
  });
  // Keep a live source through an attachment after the pending receipt's TTL.
  const msg = message();
  visible = true;
  t.db.conn
    .prepare(
      "INSERT INTO message_attachments(message_id,ord,blob_id,name,mime,size_bytes) VALUES(?,0,?,'photo.png','image/png',?)",
    )
    .run(msg.id, blobId, photo.length);
  await service.reconcile();
  t.clock.advance(30 * DAY);
  await expect(service.blobs.url({ blobId: id }, device)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  await expect(
    service.blobs.url({ blobId, derivative: 'thumbnail' }, device),
  ).resolves.toMatchObject({ url: expect.stringContaining('thumbnail') });
});
it('L12 AC 26: reconciliation preserves review, stage and pending files but only unexpired review text is locally readable', async () => {
  const prefix = 'review:' + t.ids.next('imp') + ':';
  const owners = [
    prefix + 'text:1',
    prefix + 'file:2',
    prefix + 'manifest:' + 'a'.repeat(64),
    'pending:' + t.ids.next('apr') + ':a',
    'stage:x:0',
  ];
  const ids: string[] = [];
  for (const id of owners) {
    const value = await u.deps.blobs.put(Buffer.from(id), { kind: 'skill_file', id });
    ids.push(value.id);
  }
  await service.reconcile();
  for (const [index, blobId] of ids.entries()) {
    expect(u.deps.blobs.info(blobId)?.refs).toBe(1);
    const read = (caller = desktop) =>
      service.blobs.read({ blobId, offset: 0, length: 500 }, caller);
    await expect(read(device)).rejects.toMatchObject({ code: 'blob.forbidden' });
    if (index === 0)
      await expect(read()).resolves.toMatchObject({
        bytes: Buffer.from(owners[0] ?? '').toString('base64'),
      });
    else await expect(read()).rejects.toMatchObject({ code: 'blob.forbidden' });
  }
  const textId = ids[0] ?? '';
  await writeFile(u.deps.blobs.pathOf(textId), Buffer.alloc(Buffer.byteLength(owners[0] ?? '')));
  await expect(service.blobs.url({ blobId: textId }, desktop)).rejects.toMatchObject({
    code: 'blob.not_found',
  });
  t.clock.advance(3600000);
  await expect(service.blobs.url({ blobId: ids[0] ?? '' }, desktop)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
});

it('L14 AC 26: an identical entry does not share inlined siblings or omissions across artifacts', async () => {
  const { agentId } = message();
  const one = t.ids.next('art'),
    two = t.ids.next('art');
  const { id: source } = await u.deps.blobs.put(Buffer.from('<img src="a.png">'), {
    kind: 'artifact_version',
    id: one + ':1',
  });
  for (const id of [one, two]) artifact(id, agentId, source);
  await service.reconcile();
  const check = () => {};
  let builds = 0;
  const page = (artifactId: string) =>
    service.derivatives.inlinePage({
      source,
      artifactId,
      version: 1,
      check,
      async make() {
        builds++;
        return {
          data: Buffer.from('<html>' + artifactId + '</html>'),
          omitted: [artifactId + '.png'],
        };
      },
    });
  const [a, duplicate, b] = await Promise.all([page(one), page(one), page(two)]);
  expect(builds).toBe(2);
  expect(duplicate).toEqual(a);
  expect(a.blobId).not.toBe(b.blobId);
  expect(a.omitted).toEqual([one + '.png']);
  expect(b.omitted).toEqual([two + '.png']);
  visible = true;
  await expect(service.blobs.url({ blobId: a.blobId }, device)).resolves.toMatchObject({
    url: expect.any(String),
  });
  t.db.conn.prepare("UPDATE artifacts SET state='deleted' WHERE id=?").run(one);
  await expect(service.blobs.url({ blobId: a.blobId }, device)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  await expect(service.blobs.url({ blobId: b.blobId }, device)).resolves.toMatchObject({
    url: expect.any(String),
  });
  visible = false;
  await expect(service.blobs.url({ blobId: b.blobId }, device)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
});

it('does not give desktop, HostBridge or a device access to a pending archive by digest alone', async () => {
  visible = true;
  const owner = { kind: 'export' as const, id: 'agent-import:' + t.ids.next('imp') + ':0' };
  const { id: blobId } = await u.deps.blobs.put(Buffer.from('preview only after commit'), owner);
  for (const caller of [desktop, device]) {
    await expect(service.blobs.url({ blobId }, caller)).rejects.toMatchObject({
      code: 'blob.forbidden',
    });
    await expect(
      service.blobs.read({ blobId, offset: 0, length: 5 }, caller),
    ).rejects.toMatchObject({ code: 'blob.forbidden' });
  }
  await expect(service.resolve({ id: blobId })).resolves.toBeNull();
  const { id } = message();
  t.db.write((tx) => {
    tx.conn
      .prepare(
        "insert into message_attachments(message_id,ord,blob_id,name,mime,size_bytes) values(?,0,?,'a','text/plain',25)",
      )
      .run(id, blobId);
    u.deps.blobs.addRef(tx, blobId, { kind: 'attachment', id: id + ':0' });
  });
  await expect(service.resolve({ id: blobId })).resolves.toMatchObject({ size: 25 });
  await expect(service.blobs.url({ blobId }, device)).resolves.toEqual({
    url: 'koda-blob://' + blobId,
  });
});

it('L14 §5.5: repairs only the recorded tool image, keeps live bytes and releases failed calls', async () => {
  const { step } = seedImageRead(t, 'running');
  const { conn } = t.db;
  const owner = { kind: 'tool_result' as const, id: step };
  const { id } = await u.deps.blobs.put(Buffer.from('rendition'), owner, { mime: 'image/jpeg' });
  const extra = await u.deps.blobs.put(Buffer.from('other'), owner, { mime: 'image/jpeg' });
  conn.prepare('insert into tool_result_images values(?,0,?)').run(step, id);
  t.db.write((tx) => u.deps.blobs.removeRef(tx, id, owner));
  t.clock.advance(30 * DAY);
  await service.expire();
  await service.reconcile();
  expect(u.deps.blobs.info(id)?.refs).toBe(1);
  expect(u.deps.blobs.info(extra.id)?.refs).toBe(1);
  conn.prepare("update tool_calls set status='done' where step_id=?").run(step);
  await service.reconcile();
  expect(u.deps.blobs.info(id)?.refs).toBe(1);
  expect(u.deps.blobs.info(extra.id)?.refs).toBe(0);
  await expect(service.blobs.url({ blobId: id }, desktop)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  conn.prepare("update tool_calls set status='failed' where step_id=?").run(step);
  await service.expire();
  await service.reconcile();
  expect(u.deps.blobs.info(id)?.refs).toBe(0);
});

it('L15 AC 18: a paired frame needs both a visible message and a live app on each read', async () => {
  const { id, agentId } = message();
  const step = t.ids.next('stp');
  const { id: blobId } = await u.deps.blobs.put(Buffer.from('<p>test</p>'), {
    kind: 'mcp_app',
    id: step,
  });
  let granted = true;
  const app = createBlobAccess(u.deps, {
    conversation: () => visible,
    agent: () => false,
    skill: () => false,
    template: () => false,
    mcpApp: (principal, toolCallId, digest) =>
      granted && principal === device.principal && step === toolCallId && digest === blobId,
  });
  const read = () => app.blobs.read({ blobId, offset: 0, length: 10 }, device);
  visible = true;
  await expect(read()).rejects.toMatchObject({ code: 'blob.forbidden' });
  t.db.conn
    .prepare("update messages set blocks=?,author_kind='agent',author_agent_id=? where id=?")
    .run(JSON.stringify([{ type: 'mcp-app', toolCallId: step, frameBlobId: blobId }]), agentId, id);
  await expect(read()).resolves.toMatchObject({ totalBytes: 11 });
  visible = false;
  await expect(read()).rejects.toMatchObject({ code: 'blob.forbidden' });
  visible = true;
  granted = false;
  await expect(read()).rejects.toMatchObject({ code: 'blob.forbidden' });
});

it('L14 §5.5 / L16 AC 27: repairs native ownership without rendering a digest and expires deleted messages', async () => {
  const { step, sessionId, runId, agentId } = seedImageRead(t, 'running');
  const { conn } = t.db;
  const messageId = t.ids.next('msg');
  conn
    .prepare(
      `insert into messages(id,conversation_id,session_id,run_id,ord,author_kind,author_agent_id,status,blocks,first_seq,last_seq,created_at,updated_at)
    select ?,conversation_id,?,?,1,'agent',?,'complete','[]',1,1,0,0 from runs where id=?`,
    )
    .run(messageId, sessionId, runId, agentId, runId);
  conn.prepare('update steps set message_id=? where id=?').run(messageId, step);
  const owner = { kind: 'tool_result' as const, id: step };
  const { id } = await u.deps.blobs.put(Buffer.from('vendor'), owner, { mime: 'image/png' });
  conn.prepare('insert into native_tool_files(step_id,blob_id) values(?,?)').run(step, id);
  conn
    .prepare("update tool_calls set status='done',tool_name='dropbox__read_file' where step_id=?")
    .run(step);
  t.db.write((tx) => u.deps.blobs.removeRef(tx, id, owner));
  await service.reconcile();
  expect(u.deps.blobs.info(id)?.refs).toBe(1);
  visible = true;
  for (const principal of [desktop, device]) {
    await expect(service.blobs.url({ blobId: id }, principal)).rejects.toMatchObject({
      code: 'blob.forbidden',
    });
    await expect(
      service.blobs.read({ blobId: id, offset: 0, length: 1 }, principal),
    ).rejects.toMatchObject({ code: 'blob.forbidden' });
  }
  await expect(service.resolve({ id })).resolves.toBeNull();
  conn.prepare("update messages set status='deleted' where id=?").run(messageId);
  await service.expire();
  expect(u.deps.blobs.info(id)?.refs).toBe(0);
});

it('L23 §9: only the desktop reads the picture of an action, and only in a visible reply', async () => {
  const { step, sessionId, runId, agentId } = seedImageRead(t, 'done');
  const { conn } = t.db;
  const messageId = t.ids.next('msg');
  conn
    .prepare(
      `insert into messages(id,conversation_id,session_id,run_id,ord,author_kind,author_agent_id,status,blocks,first_seq,last_seq,created_at,updated_at)
    select ?,conversation_id,?,?,1,'agent',?,'complete','[]',1,1,0,0 from runs where id=?`,
    )
    .run(messageId, sessionId, runId, agentId, runId);
  conn.prepare('update steps set message_id=? where id=?').run(messageId, step);
  const owner = { kind: 'tool_result' as const, id: step };
  const { id } = await u.deps.blobs.put(Buffer.from('screen'), owner, { mime: 'image/png' });
  const loose = await u.deps.blobs.put(Buffer.from('page text'), owner, { mime: 'text/plain' });
  conn.prepare('insert into tool_result_images values(?,0,?)').run(step, id);
  visible = true;
  const read = (blobId: string, principal = desktop) =>
    service.blobs.read({ blobId, offset: 0, length: 1 }, principal);
  const refused = { code: 'blob.forbidden' };

  await expect(read(id)).rejects.toMatchObject(refused); // a file that the agent read
  conn.prepare("update tool_calls set tool_name='browser_screenshot' where step_id=?").run(step);
  await expect(read(id)).resolves.toMatchObject({ mime: 'image/png' });
  await expect(read(id, device)).rejects.toMatchObject(refused);
  await expect(read(loose.id)).rejects.toMatchObject(refused);
  for (const status of ['superseded', 'deleted']) {
    conn.prepare('update messages set status=? where id=?').run(status, messageId);
    await expect(read(id)).rejects.toMatchObject(refused);
  }
});
