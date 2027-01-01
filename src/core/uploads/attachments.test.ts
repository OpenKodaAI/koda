import { existsSync } from 'node:fs';
import { beforeEach, afterEach, it, expect } from 'vitest';
import sharp from 'sharp';
import { migratedTestDb, seedToolRun, seedSession, type MigratedTestDb } from '../db/testing';
import { desktop, device, testUpload } from './test-upload';
import { accessible, addMessage, fakeVoice } from './test-message';
import { pcm, pdf } from './media-fixtures';
import { createBlobAccess } from './blobs';
import { createAttachments } from './attachments';
import { sessionImage } from './block-images';
import { DAY, sanitizeUploads } from './receipts';

let t: MigratedTestDb;
let u: ReturnType<typeof testUpload>;
let att: ReturnType<typeof createAttachments>;
let m: ReturnType<typeof seedSession>;
let messageId: string;
let f: ReturnType<typeof fakeVoice>;

function attachments(visibility: Parameters<typeof createBlobAccess>[1] = accessible) {
  const access = createBlobAccess(u.deps, visibility);
  return createAttachments(u.deps, u.api.claims, access, {
    visibility,
    provider: f.provider,
    appendTranscript() {},
    truncate: (text, max) => ({ text: text.slice(0, max), truncated: text.length > max }),
  });
}

beforeEach(() => {
  t = migratedTestDb();
  u = testUpload(t);
  m = seedSession(t.db, t.ids);
  messageId = addMessage(u, m);
  f = fakeVoice(u, t.logger);
  att = attachments();
});
afterEach(async () => {
  f.close();
  await u.close();
  t.close();
});

it('L14 AC 1 stores one digest with two attachment owners and collects after both conversations are gone', async () => {
  const session = { sessionId: t.ids.next('ses'), conversationId: t.ids.next('cnv') };
  t.db.conn
    .prepare(
      "insert into conversations(id,kind,title,lead_agent_id,created_at,updated_at) values(?,'dm','second',?,0,0)",
    )
    .run(session.conversationId, m.agentId);
  t.db.conn
    .prepare(
      "insert into sessions(id,conversation_id,opened_reason,seed,created_at) values(?,?,'new','empty',0)",
    )
    .run(session.sessionId, session.conversationId);
  const other = addMessage(u, session);
  const one = await u.put(Buffer.from('identical'));
  const two = await u.put(Buffer.from('identical'));
  t.db.write((tx) => {
    att.attach(tx, 'local-desktop', messageId, [one]);
    att.attach(tx, 'local-desktop', other, [two]);
  });
  expect(one.blobId).toBe(two.blobId);
  expect(u.deps.blobs.info(one.blobId)?.refs).toBe(2);
  expect(att.list(messageId)).toMatchObject([
    { name: 'file.txt', url: 'koda-blob://' + one.blobId },
  ]);
  const path = u.deps.blobs.pathOf(one.blobId);
  t.db.write((tx) => {
    att.release(tx, messageId);
    att.release(tx, other);
    tx.conn.prepare('DELETE FROM conversations').run();
  });
  expect(existsSync(path)).toBe(true);
  t.clock.advance(DAY + 1);
  u.storage.jobs.enqueue({ kind: 'blobs.gc' });
  await u.storage.runner.drain();
  expect(existsSync(path)).toBe(false);
});
it('L14 AC 4 enforces the message limits and never trusts forged DTO sizes or names', async () => {
  const file = await u.put(Buffer.from('sample'));
  const forged = { ...file, name: 'fake.jpg', sizeBytes: 1, mime: 'image/jpeg' };
  const attach = (count: number) =>
    t.db.write((tx) => att.attach(tx, desktop.principal, messageId, Array(count).fill(forged)));
  expect(() => attach(11)).toThrowError(expect.objectContaining({ code: 'upload.too_large' }));
  expect(() => attach(2)).toThrow();
  attach(1);
  expect(att.list(messageId)).toMatchObject([
    { name: 'file.txt', sizeBytes: 6, mime: 'text/plain' },
  ]);
});
it('L14 AC 6 adapts an EXIF photo afresh for each provider and remaining image slot', async () => {
  const photo = await sharp({
    create: { width: 4000, height: 1800, channels: 3, background: 'red' },
  })
    .withMetadata()
    .jpeg()
    .toBuffer();
  const file = await u.put(photo, 'photo.jpg');
  t.db.write((tx) => att.attach(tx, 'local-desktop', messageId, [file]));
  const sent = await att.parts(messageId, { input: ['text'] });
  expect(sent).toEqual([{ type: 'text', text: '[image photo.jpg, 4000×1800]' }]);
  const [part] = await att.parts(messageId, { input: ['image'] });
  if (part?.type !== 'image') throw new Error('Expected inline image');
  const meta = await sharp(part.image).metadata();
  expect(meta).toMatchObject({ format: 'jpeg', width: 2048 });
  expect(meta.exif).toBeUndefined();
  expect(await att.parts(messageId, { input: ['image'] }, undefined, { imageSlots: 0 })).toEqual(
    sent,
  );
  expect(
    t.db.conn
      .prepare("SELECT count(*) FROM blob_derivatives WHERE kind='model-image'")
      .pluck()
      .get(),
  ).toBe(1);
});
it('L07 §5.5 and L14 §5.4 skip pruned ordinals before conversion and image selection', async () => {
  const photo = (background: string) =>
    sharp({
      create: { width: 16, height: 16, channels: 3, background },
    })
      .png()
      .toBuffer();
  const files = [
    await u.put(await photo('red'), 'past.png'),
    await u.put(Buffer.from('Retained attachment'), 'keep.txt'),
    await u.put(pcm(1), 'recording.wav'),
    await u.put(await photo('green'), 'current.png'),
    await u.put(pdf(1), 'past.pdf'),
  ];
  t.db.write((tx) => att.attach(tx, desktop.principal, messageId, files));
  f.paths.transcription = f.nearby;
  const result = await att.parts(messageId, { input: ['text', 'image'] }, undefined, {
    modelId: f.local,
    imageSlots: 1,
    skipOrdinals: new Set([0, 2, 4]),
  });
  const skipped = { type: 'text', text: '' };
  expect(result).toMatchObject([
    skipped,
    { type: 'text', text: expect.stringContaining('Retained attachment') },
    skipped,
    { type: 'image' },
    skipped,
  ]);
  expect(f.calls).toHaveLength(0);
  expect(t.db.conn.prepare('SELECT kind,source_blob_id FROM blob_derivatives').all()).toEqual([
    { kind: 'model-image', source_blob_id: files[3]?.blobId },
  ]);
});

it('L14 AC 7 uses extracted text for 300 pages and scopes late page reads to the conversation', async () => {
  const file = await u.put(pdf(300), 'report.pdf');
  t.db.write((tx) => att.attach(tx, 'local-desktop', messageId, [file]));
  const [part] = await att.parts(messageId, {
    input: ['pdf'],
    pdfLimits: { maxPages: 100, maxBytes: 32_000_000 },
  });
  expect(part).toMatchObject({ type: 'text', text: expect.stringContaining('Example page 1') });
  const read = { messageId, conversationId: m.conversationId, ord: 0, pages: '299-300' };
  expect(await att.read(read)).toContain('Example page 300');
  await expect(att.read({ ...read, conversationId: t.ids.next('cnv') })).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  await expect(att.read({ ...read, pages: '0-999999999999' })).rejects.toMatchObject({
    code: 'rpc.invalid_input',
  });
});
it('L14 AC 36 scopes explicit transcription consent to one attached ordinal and destination', async () => {
  f.paths.transcription = f.remote;
  const file = await u.put(pcm(), 'record.wav');
  const runId = t.ids.next('run');
  const selected = await u.put(pcm(), 'record.wav');
  const other = addMessage(u, m);
  t.db.write((tx) => {
    att.attach(tx, 'local-desktop', messageId, [file]);
    att.attach(tx, 'local-desktop', other, [selected], new Map([[0, f.remote]]), runId);
  });
  const parts = (id: string) =>
    att.parts(id, { input: ['text'] }, undefined, { modelId: f.local, runId });
  expect(await parts(messageId)).toMatchObject([{ text: expect.stringContaining('[audio') }]);
  expect(f.calls).toHaveLength(0);
  t.db.conn
    .prepare(
      "UPDATE message_attachments SET flags=json_set(flags,'$.transcribeWith',?) WHERE message_id=?",
    )
    .run(f.remote, messageId);
  expect(await parts(messageId)).toMatchObject([{ text: expect.stringContaining('[audio') }]);
  expect(
    await att.parts(other, { input: ['text'] }, undefined, {
      modelId: f.local,
      runId: t.ids.next('run'),
    }),
  ).toMatchObject([{ text: expect.stringContaining('[audio') }]);
  expect(f.calls).toHaveLength(0);
  expect(await parts(other)).toEqual([{ type: 'text', text: 'Transcribed words' }]);
  expect(await parts(messageId)).toMatchObject([{ text: expect.stringContaining('[audio') }]);
  expect(await parts(other)).toEqual([{ type: 'text', text: 'Transcribed words' }]);
  expect(f.calls).toHaveLength(1);
  t.db.write((tx) => sanitizeUploads(tx.conn));
  expect(await parts(other)).toMatchObject([{ text: expect.stringContaining('[audio') }]);
  f.paths.transcription = f.nearby;
  expect(await parts(messageId)).toEqual([{ type: 'text', text: 'Transcribed words' }]);
  expect(f.calls.map((call) => call.modelId)).toEqual([f.remote, f.nearby]);
});

it('L14 §5.4 checks both actors before automatic transcription and keeps provider attribution', async () => {
  const blocked = new Set<string>();
  const visibility = {
    ...accessible,
    conversation: (principal: string) => !blocked.has(principal),
  };
  const guarded = attachments(visibility);
  f.paths.transcription = f.nearby;
  const reader = `device:${t.ids.next('dev')}` as const;
  const file = await u.put(pcm(), 'voice.wav', device);
  t.db.write((tx) => guarded.attach(tx, device.principal, messageId, [file]));
  const parts = () =>
    guarded.parts(messageId, { input: ['text'] }, undefined, {
      principal: device.principal,
      reader,
      modelId: f.local,
      runId: t.ids.next('run'),
    });
  for (const denied of [reader, device.principal]) {
    blocked.add(denied);
    await expect(parts()).rejects.toMatchObject({ code: 'blob.forbidden' });
    expect(f.calls).toHaveLength(0);
    blocked.clear();
  }
  expect(await parts()).toEqual([{ type: 'text', text: 'Transcribed words' }]);
  expect(f.calls).toMatchObject([{ principal: device.principal, modelId: f.nearby }]);
  blocked.add(reader);
  await expect(parts()).rejects.toMatchObject({ code: 'blob.forbidden' });
  expect(f.calls).toHaveLength(1);
});

it('L14 AC 7 reads a valid requested page range independently of the native model cap', async () => {
  const file = await u.put(pdf(300), 'report.pdf');
  t.db.write((tx) => att.attach(tx, desktop.principal, messageId, [file]));
  const text = await att.read({
    conversationId: m.conversationId,
    messageId,
    ord: 0,
    pages: '150-260,230-275',
  });
  expect(text).toContain('Example page 150');
  expect(text).toContain('Example page 275');
  expect(text).not.toContain('Example page 276');
  expect(text.match(/Example page 250/g)).toHaveLength(1);
});

it('L14 AC 36 does not replay live permission after a copy, restart or end of turn', async () => {
  f.paths.transcription = f.remote;
  const runId = t.ids.next('run');
  const fork = addMessage(u, m);
  const file = await u.put(pcm(), 'voice.wav');
  t.db.write((tx) => {
    att.attach(tx, desktop.principal, messageId, [file], new Map([[0, f.remote]]), runId);
    att.copy(tx, messageId, fork);
  });
  const reboot = attachments();
  const expectBlocked = async (service: typeof att, id: string) => {
    expect(
      await service.parts(id, { input: ['text'] }, undefined, { runId, modelId: f.local }),
    ).toMatchObject([{ text: expect.stringContaining('[audio') }]);
  };
  await expectBlocked(att, fork);
  await expectBlocked(reboot, messageId);
  att.endTurn(runId);
  await expectBlocked(att, messageId);
  expect(f.calls).toHaveLength(0);
});

it('binds imported bytes once to a recording and once to a separate speech block, without inheriting authorization', async () => {
  const { blobs } = u.deps;
  const data = Buffer.from('recording bytes');
  const { id: blobId, sizeBytes } = await blobs.put(data, { kind: 'export', id: 'stage' });
  const title = 'brief.wav';
  const audio = { type: 'audio', blobId, title, waveform: Array(64).fill(0.5), durationSeconds: 2 };
  const seed = () => {
    t.db.conn.prepare("update conversations set origin='import' where id=?").run(m.conversationId);
    t.db.conn
      .prepare('update messages set blocks=? where id=?')
      .run(JSON.stringify([audio, audio]), messageId);
  };
  const files = [
    {
      blobId,
      name: title,
      mime: 'audio/wav',
      durationMs: 2000,
      sizeBytes,
      url: 'https://invalid.test/x',
    },
  ];
  seed();
  t.db.write((tx) => att.import(tx, messageId, files));
  expect(att.audio(messageId)).toHaveLength(1);
  expect(att.list(messageId)[0]?.url).toBe('koda-blob://' + blobId);
  const owners = () =>
    t.db.conn
      .prepare(
        "select owner_kind,owner_id from blob_refs where owner_kind!='export' order by owner_kind,owner_id",
      )
      .all();
  expect(owners()).toEqual([
    { owner_kind: 'attachment', owner_id: messageId + ':0' },
    { owner_kind: 'audio_block', owner_id: messageId + ':1' },
  ]);
  expect(
    t.db.conn
      .prepare("select json_extract(flags,'$.transcribeWith') from message_attachments")
      .pluck()
      .get(),
  ).toBeNull();
  f.paths.transcription = f.remote;
  expect(
    await att.parts(messageId, { input: ['text'] }, undefined, {
      principal: 'system',
      reader: device.principal,
      modelId: f.local,
      runId: t.ids.next('run'),
    }),
  ).toMatchObject([{ text: '[audio brief.wav, 2s]' }]);
  expect(f.calls).toHaveLength(0);
  const other = addMessage(u, m);
  t.db.write((tx) => {
    att.copy(tx, messageId, other);
    att.release(tx, messageId);
  });
  expect(att.list(other)).toHaveLength(1);
  expect(owners()).toHaveLength(2);
  t.db.write((tx) => att.release(tx, other));
  expect(owners()).toEqual([]);
  expect(blobs.info(blobId)?.refs).toBe(1);
});

it('refuses history ownership outside import or when attachment size disagrees with the staged blob', async () => {
  const { id: blobId, sizeBytes } = await u.deps.blobs.put(Buffer.from('data'), {
    kind: 'export',
    id: 'stage',
  });
  const bind = (size: number) =>
    t.db.write((tx) =>
      att.import(tx, messageId, [{ blobId, sizeBytes: size, name: 'name', mime: 'text/plain' }]),
    );
  expect(() => bind(sizeBytes)).toThrow(expect.objectContaining({ code: 'rpc.invalid_input' }));
  t.db.conn.prepare("update conversations set origin='import' where id=?").run(m.conversationId);
  expect(() => bind(sizeBytes + 1)).toThrow(expect.objectContaining({ code: 'rpc.invalid_input' }));
  expect(att.list(messageId)).toEqual([]);
  expect(u.deps.blobs.info(blobId)?.refs).toBe(1);
});

it('ties each archived image to its message, live block and digest across a fork and deletion', async () => {
  const { blobs } = u.deps;
  const { id } = await blobs.put(
    Buffer.from('cover'),
    { kind: 'export', id: 'agent-import:example:1' },
    { mime: 'image/png' },
  );
  const { id: second } = await blobs.put(
    Buffer.from('thumbnail'),
    { kind: 'export', id: 'agent-import:example:2' },
    { mime: 'image/png' },
  );
  const set = (msg: string, blocks: unknown[]) =>
    t.db.conn.prepare('update messages set blocks=? where id=?').run(JSON.stringify(blocks), msg);
  const src = 'koda-blob://' + id;
  const gallery = {
    type: 'images',
    images: [{ id: 'cover', alt: 'cover', src, width: 1, height: 1 }],
  };
  const link = {
    type: 'link',
    url: 'https://example.invalid',
    site: 'source',
    title: 'cover',
    image: src,
    favicon: 'koda-blob://' + second + '?d=thumbnail',
  };
  const blocks = [
    gallery,
    link,
    { type: 'cards', layout: 'grid', cards: [{ id: 'art', title: 'A', image: src }] },
  ];
  t.db.conn.prepare("update conversations set origin='import' where id=?").run(m.conversationId);
  set(messageId, blocks);
  const owned = (msg: string) =>
    t.db.conn
      .prepare(
        "select owner_id from blob_refs where owner_kind='image_block' and substr(owner_id,1,?)=? order by owner_id",
      )
      .pluck()
      .all(msg.length + 1, msg + ':');
  const allowed = createBlobAccess(u.deps, {
    ...accessible,
    conversation: (_, conversation) => conversation === m.conversationId,
  });
  const denied = createBlobAccess(u.deps, { ...accessible, conversation: () => false });
  const forbidden = expect.objectContaining({ code: 'blob.forbidden' });
  expect(() => allowed.authorize(desktop.principal, id)).toThrow(forbidden);
  t.db.write((tx) => att.import(tx, messageId, []));
  expect(owned(messageId)).toEqual([':0', ':1', ':1', ':2'].map((s) => messageId + s));
  for (const { principal } of [desktop, device]) {
    expect(allowed.authorize(principal, id).status).toBe('ok');
    expect(() => denied.authorize(principal, id)).toThrow(forbidden);
  }
  expect(allowed.authorize(device.principal, second).status).toBe('ok');
  set(messageId, [gallery, { ...link, favicon: src }, blocks[2]]);
  for (const who of [desktop, device])
    expect(() => allowed.authorize(who.principal, second)).toThrow(forbidden);
  set(messageId, blocks);
  const fork = addMessage(u, m);
  set(fork, blocks);
  t.db.write((tx) => {
    att.copy(tx, messageId, fork);
    att.release(tx, messageId);
  });
  expect(owned(messageId)).toEqual([]);
  expect(owned(fork)).toHaveLength(4);
  expect(allowed.authorize(device.principal, id).status).toBe('ok');
  t.db.write((tx) => att.release(tx, fork));
  expect(owned(fork)).toEqual([]);
  expect(() => allowed.authorize(device.principal, id)).toThrow(forbidden);
});

it('requires a render source in the same session and retains only blocks before a discarded attempt', async () => {
  const { agentId, sessionId, runId } = seedToolRun(t);
  const conversationId = String(
    t.db.conn.prepare('select conversation_id from sessions where id=?').pluck().get(sessionId),
  );
  const source = addMessage(u, { conversationId, sessionId });
  t.db.conn.prepare('update messages set run_id=? where id=?').run(runId, source);
  const step = t.ids.next('stp');
  t.db.write(({ conn }) => {
    conn
      .prepare(
        "insert into steps(id,run_id,session_id,kind,status,ord,created_at) values(?,?,?,'tool','running',1,0)",
      )
      .run(step, runId, sessionId);
    conn
      .prepare(
        `insert into tool_calls(step_id,run_id,session_id,agent_id,tool_name,args_json,args_digest,classes,status,view_kind,requested_at)
     values(?,?,?,?,'render_block','{}',?,'[]','running','block',0)`,
      )
      .run(step, runId, sessionId, agentId, 'a'.repeat(64));
  });
  const { id } = await u.deps.blobs.put(
    Buffer.from('rendered'),
    { kind: 'tool_result', id: step },
    { mime: 'image/png' },
  );
  const block = {
    type: 'links',
    links: [
      {
        site: 'site',
        title: 'example',
        url: 'https://example.invalid',
        image: 'koda-blob://' + id,
      },
    ],
  };
  const write = (target: string, index: number) =>
    t.db.write((tx) => {
      tx.conn
        .prepare('update messages set blocks=? where id=?')
        .run(JSON.stringify(Array(index + 1).fill(block)), target);
      att.renderImages(tx, target, index);
    });
  const refs = () =>
    t.db.conn
      .prepare(
        "select owner_id from blob_refs where owner_kind='image_block' and blob_id=? order by owner_id",
      )
      .pluck()
      .all(id);
  expect(() => write(messageId, 0)).toThrow(expect.objectContaining({ code: 'blob.forbidden' }));
  expect(refs()).toEqual([]);
  write(source, 0);
  expect(sessionImage(t.db.conn, sessionId, id)).toBe(true);
  expect(sessionImage(t.db.conn, m.sessionId, id)).toBe(false);
  t.db.conn.prepare("update messages set branch='rewound' where id=?").run(source);
  expect(sessionImage(t.db.conn, sessionId, id)).toBe(false);
  t.db.conn.prepare("update messages set branch='current' where id=?").run(source);
  write(source, 1);
  expect(refs()).toEqual([source + ':0', source + ':1']);
  t.db.write((tx) => {
    att.discardImages(tx, source, 1);
    tx.conn.prepare('update messages set blocks=? where id=?').run(JSON.stringify([block]), source);
  });
  expect(refs()).toEqual([source + ':0']);
  const access = createBlobAccess(u.deps, accessible);
  expect(access.authorize(device.principal, id).status).toBe('ok');
  t.db.write((tx) => att.release(tx, source));
  expect(refs()).toEqual([]);
  expect(() => access.authorize(device.principal, id)).toThrow(
    expect.objectContaining({ code: 'blob.forbidden' }),
  );
  expect(() => access.authorize(desktop.principal, id)).toThrow(
    expect.objectContaining({ code: 'blob.forbidden' }),
  );
});

it('refuses a copy with an unowned image and cannot acquire it through reconciliation', async () => {
  const { id } = await u.deps.blobs.put(Buffer.from('unrelated'), {
    kind: 'export',
    id: 'agent-import:unreadable:1',
  });
  const copied = addMessage(u, m);
  const block = {
    type: 'images',
    images: [{ id: 'cover', alt: 'cover', src: 'koda-blob://' + id, width: 1, height: 1 }],
  };
  const copy = () =>
    t.db.write((tx) => {
      tx.conn
        .prepare('update messages set blocks=? where id in (?,?)')
        .run(JSON.stringify([block]), messageId, copied);
      att.copy(tx, messageId, copied);
    });
  expect(copy).toThrow(expect.objectContaining({ code: 'blob.forbidden' }));
  const access = createBlobAccess(u.deps, accessible);
  await access.reconcile();
  expect(() => access.authorize(device.principal, id)).toThrow(
    expect.objectContaining({ code: 'blob.forbidden' }),
  );
});
