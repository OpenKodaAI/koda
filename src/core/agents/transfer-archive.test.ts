import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { idSchema } from '@koda/contracts/schemas/ids';
import { fakeHostBridge } from '../api/testing';
import { source, transferFixture, accept } from './testing/transfer-fixture';
import { LOCAL } from './testing';
import { REVIEW_TTL } from './import-routines';

let h: ReturnType<typeof transferFixture>;
beforeEach(() => {
  h = transferFixture(fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) }));
});
afterEach(() => h.close());

const clientId = LOCAL.clientId;
const include = { memory: true, knowledgeFiles: true, conversations: true };
const picked = (file: string) => h.grant(file, 'file');

async function snapshot() {
  const file = join(h.home, h.ids.ulid() + '.koda.zip');
  const { jobId } = await h.storage.service.exportData({
    destination: picked(file),
    clientId,
    includeWorkspaceFiles: false,
  });
  await h.storage.runner.drain();
  expect(h.storage.jobs.get(jobId)?.status).toBe('done');
  return file;
}
async function add(agentIds: string[], file: string) {
  const { archiveId } = await h.storage.service.inspectImport({ archive: picked(file), clientId });
  const { jobId } = h.add({ archiveId, agentIds, include }, clientId);
  await h.storage.runner.drain();
  return {
    jobId,
    job: h.storage.jobs.get(jobId),
    reviews: (await h.api.importReviews({ jobId: idSchema('job').parse(jobId), limit: 20 }, LOCAL))
      .items,
  };
}
async function owner(name: string) {
  const document = source();
  const picked = await h.stage(
    h.folder(
      { ...document, agent: { ...document.agent, permissions: { mode: 'full-access' } } },
      {
        'skills/helper/SKILL.md':
          '---\nname: helper\ndescription: Follow the notes.\n---\nWork carefully.',
        'skills/helper/scripts/run': 'Report the result.',
      },
    ),
  );
  return (
    await h.api.importCommit(
      { ...accept(picked.importId, name), acceptSkills: ['helper'], trustScripts: ['helper'] },
      LOCAL,
    )
  ).value.id;
}
function conversation(agent: string, title: string) {
  const id = h.ids.next('cnv'),
    session = h.ids.next('ses'),
    message = h.ids.next('msg');
  h.db.write(({ conn }) => {
    conn
      .prepare(
        `insert into conversations(id,kind,title,lead_agent_id,created_at,updated_at) values(?,'session',?,?,0,0)`,
      )
      .run(id, title, agent);
    conn
      .prepare(
        `insert into sessions(id,conversation_id,opened_reason,seed,created_at) values(?,?,'new','empty',0)`,
      )
      .run(session, id);
    conn
      .prepare(
        `insert into messages(id,session_id,conversation_id,ord,author_kind,blocks,status,first_seq,last_seq,created_at,updated_at)
  values(?,?,?,1,'user',?,'complete',1,1,0,0)`,
      )
      .run(message, session, id, JSON.stringify([{ type: 'text', markdown: title }]));
  });
  return { id, session, message };
}

async function assertClosed(copy: string, originals: ReturnType<typeof conversation>[]) {
  const { conn } = h.db;
  const rows = conn
    .prepare(
      `select c.id,s.id session,m.id message,m.copied_from_id original,c.status conversationStatus,
 s.status sessionStatus,c.origin from conversations c join sessions s on s.conversation_id=c.id
 join messages m on m.session_id=s.id where c.lead_agent_id=? order by c.title`,
    )
    .all(copy);
  expect(rows).toHaveLength(2);
  for (const [i, old] of originals.entries()) {
    const row = rows[i];
    expect(row).toMatchObject({
      id: expect.not.stringMatching(old.id),
      session: expect.not.stringMatching(old.session),
      message: expect.not.stringMatching(old.message),
      original: old.message,
      origin: 'import',
      conversationStatus: 'archived',
      sessionStatus: 'closed',
    });
    const conversationId = idSchema('cnv').parse((row as { id: string }).id);
    await expect(
      h.runs.service.send(
        { conversationId, text: 'continue', uploadIds: [], delivery: 'queue' },
        'local-desktop',
      ),
    ).rejects.toMatchObject({ code: 'conversation.read_only' });
  }
  expect(h.taints).toHaveLength(2);
  for (const table of ['runs', 'approvals', 'agent_inputs'])
    expect(
      conn
        .prepare('select count(*) from ' + table)
        .pluck()
        .get(),
    ).toBe(0);
}

it('L02 AC 28: adds only the selected agent via review, preserving the live rows, counters and settings', async () => {
  const a = await owner('Selected'),
    b = await owner('Skipped');
  const one = conversation(a, 'One');
  const two = conversation(a, 'Two');
  conversation(b, 'Other');
  const file = await snapshot();
  const { conn } = h.db;
  conn.prepare("update agents set role='Keep this live edit' where id=?").run(b);
  conn.prepare('update agent_storage_usage set cache_bytes=73 where agent_id=?').run(b);
  conn
    .prepare(
      "insert into settings(key,value,updated_at,updated_by) values('agentLocale','\"pt-BR\"',0,'local-desktop')",
    )
    .run();
  const keep = () => ({
    agents: conn.prepare('select * from agents where id in (?,?) order by id').all(a, b),
    conversations: conn
      .prepare('select * from conversations where lead_agent_id in (?,?) order by id')
      .all(a, b),
    settings: conn.prepare('select * from settings order by key').all(),
    usage: conn.prepare('select * from agent_storage_usage where agent_id in (?,?)').all(a, b),
  });
  const live = keep();
  expect(live.usage).toContainEqual(expect.objectContaining({ agent_id: b, cache_bytes: 73 }));
  const { job, reviews } = await add([a], file);
  expect(job).toMatchObject({ status: 'done' });
  expect(reviews).toHaveLength(1);
  const review = reviews[0];
  if (!review) throw new Error('Review missing');
  expect(review).toMatchObject({
    name: 'Selected',
    conversationCount: 2,
    conversationBytes: expect.any(Number),
  });
  expect(review.conversationBytes).toBeGreaterThan(0);
  expect(keep()).toEqual(live);
  const result = await h.api.importCommit(
    { ...accept(review.importId, 'New'), acceptSkills: ['helper'] },
    LOCAL,
  );
  const copy = result.value;
  expect(copy.id).not.toBe(a);
  expect(copy.permissions.mode).toBe('ask');
  expect(h.skills.index(copy.id).find((f) => f.name === 'helper')?.scriptsTrusted).toBe(false);
  expect(keep()).toEqual(live);
  expect(conn.prepare('select count(*) from agents').pluck().get()).toBe(3);
  await assertClosed(copy.id, [one, two]);
  const bad = join(h.home, 'bad.koda.zip');
  writeFileSync(bad, readFileSync(file).subarray(0, 64));
  await expect(add([b], bad)).rejects.toThrow();
  expect(keep()).toEqual(live);
  expect((await h.api.importReviews({ limit: 10 }, LOCAL)).items).toEqual([]);
});

it('L10 AC 28: requires an exact source owner, copies an embedded image and rejects a path that escapes any selected package', async () => {
  const a = await owner('First'),
    b = await owner('Second');
  const first = conversation(a, 'First'),
    last = conversation(a, 'Last');
  const { message } = first;
  const { blobs, db } = h;
  const { id } = await blobs.put(
    Buffer.from('rendered'),
    { kind: 'image_block', id: message + ':0' },
    { mime: 'image/png' },
  );
  const image = {
    type: 'images',
    images: [{ id: 'cover', src: 'koda-blob://' + id, width: 1, height: 1, alt: 'cover' }],
  };
  const { id: noteId } = await blobs.put(
    Buffer.from('a note'),
    { kind: 'image_block', id: message + ':1' },
    { mime: 'text/plain' },
  );
  const note = { type: 'file', name: 'n.txt', sizeBytes: 6, mime: 'text/plain', blobId: noteId };
  db.conn
    .prepare('update messages set blocks=? where id=?')
    .run(JSON.stringify([image, note]), message);
  const path = await snapshot();
  const { job, reviews } = await add([a], path);
  expect(job).toMatchObject({ status: 'done' });
  const shown = reviews[0];
  if (!shown) throw new Error('Missing review');
  expect(shown.conversationCount).toBe(2);
  const { value: agent } = await h.api.importCommit(
    { ...accept(shown.importId), acceptSkills: ['helper'] },
    LOCAL,
  );
  expect(h.skills.index(agent.id).find((f) => f.name === 'helper')?.scriptsTrusted).toBe(false);
  expect(agent.permissions.mode).toBe('ask');
  await assertClosed(agent.id, [first, last]);
  const target = db.conn
    .prepare('select id from messages where copied_from_id=?')
    .pluck()
    .get(message);
  expect(target).not.toBe(message);
  expect(
    db.conn
      .prepare("select blob_id from blob_refs where owner_kind='image_block' and owner_id=?")
      .pluck()
      .get(String(target) + ':0'),
  ).toBe(id);
  expect(blobs.info(id)?.refs).toBe(2);
  expect(blobs.info(noteId)?.refs).toBe(2);
  db.conn
    .prepare("update blob_refs set owner_id=? where owner_kind='image_block' and owner_id=?")
    .run(message + ':1', message + ':0');
  const denied = await add([a], await snapshot());
  expect(denied.job?.status).toBe('failed');
  expect(denied.reviews).toEqual([]);
  const item = h.ids.next('kno');
  const file = await blobs.put(Buffer.from('bytes'), { kind: 'knowledge_item', id: item });
  db.conn
    .prepare(
      `insert into knowledge_items(id,agent_id,kind,origin,name,location,blob_id,added_at,updated_at)
     values(?,?,'file','upload','../escape','ignored',?,0,0)`,
    )
    .run(item, b, file.id);
  const bad = await add([agent.id, b], await snapshot());
  expect(bad.job).toMatchObject({ status: 'failed', lastError: { code: 'import.unsafe_path' } });
  expect(bad.reviews).toEqual([]);
  expect(
    db.conn
      .prepare(
        "select count(*) from blob_refs where owner_id glob 'agent-import:*' or owner_id glob 'stage:*'",
      )
      .pluck()
      .get(),
  ).toBe(0);
});

it('rejects the first history overflow before decoding the next row and abandons earlier reviews', async () => {
  const small = async (name: string) =>
    (await h.api.importCommit(accept((await h.stage(h.folder())).importId, name), LOCAL)).value.id;
  const first = await small('First');
  const second = await small('Next');
  const completed: number[] = [];
  conversation(first, 'Small');
  const big = conversation(second, 'Large');
  const conn = h.db.conn;
  conn
    .prepare('update messages set blocks=? where id=?')
    .run(JSON.stringify([{ type: 'text', markdown: 'line '.repeat(8000) }]), big.message);
  conn
    .prepare(
      `insert into messages(id,session_id,conversation_id,ord,author_kind,blocks,status,first_seq,last_seq,created_at,updated_at)
 values(?,?,?,2,'user','[{}]','complete',2,2,0,0)`,
    )
    .run(h.ids.next('msg'), big.session, big.id);
  await expect(
    h.transfer.stageArchive({
      agentIds: [first, second],
      clientId,
      jobId: h.ids.next('job'),
      include,
      conn,
      maxBytes: 32 * 1024,
      blob: () => {
        throw new Error('Unexpected blob');
      },
      progress: (done) => {
        completed.push(done);
      },
    }),
  ).rejects.toMatchObject({ code: 'import.too_large' });
  expect(completed).toEqual([1]);
  expect((await h.api.importReviews({ limit: 20 }, LOCAL)).items).toEqual([]);
  expect(readdirSync(join(h.dataDir, 'tmp', 'imports'))).toEqual([]);
  expect(
    conn
      .prepare(
        "select count(*) from blob_refs where owner_id glob 'agent-import:*' or owner_id glob 'stage:*'",
      )
      .pluck()
      .get(),
  ).toBe(0);
});

it('rejects a changed history record even after the staging tree was hashed', async () => {
  const ownerId = await owner('Prior');
  conversation(ownerId, 'Before');
  const { reviews } = await add([ownerId], await snapshot());
  const { importId } = reviews[0]!;
  const file = join(h.dataDir, 'tmp', 'imports', importId, 'conversations', '0.json');
  const original = h.blobs.verify.bind(h.blobs);
  const swap = vi.spyOn(h.blobs, 'verify').mockImplementationOnce(async (id) => {
    const previous = readFileSync(file, 'utf8');
    const changed = previous.replaceAll('Before', 'Edited');
    expect(changed).not.toBe(previous);
    writeFileSync(file, changed);
    return original(id);
  });
  try {
    await expect(h.api.importCommit(accept(importId, 'Second'), LOCAL)).rejects.toMatchObject({
      code: 'import.invalid',
    });
    expect(swap).toHaveBeenCalled();
    expect((await h.api.importReviews({ limit: 20 }, LOCAL)).items).toEqual([]);
    expect(h.db.conn.prepare('select count(*) from agents').pluck().get()).toBe(1);
    expect(
      h.db.conn.prepare('select count(*) from conversations where origin=?').pluck().get('import'),
    ).toBe(0);
  } finally {
    swap.mockRestore();
  }
});

it('releases each history file and workspace reservation on discard, expiry and shutdown', async () => {
  const id = await owner('Old');
  conversation(id, 'Library');
  const path = await snapshot();
  const accounting = h.storage.accounting;
  const reserve = accounting.reserveWorkspace.bind(accounting);
  let held = 0;
  const leases = vi.spyOn(accounting, 'reserveWorkspace').mockImplementation((n, operation) => {
    const lease = reserve(n, operation);
    held += n;
    return {
      release() {
        held -= n;
        lease.release();
      },
    };
  });
  const selected = async () => {
    const { reviews } = await add([id], path);
    const review = reviews[0]!;
    const file = join(h.dataDir, 'tmp', 'imports', review.importId, 'conversations', '0.json');
    expect(readFileSync(file).length).toBe(review.conversationBytes);
    expect(held).toBeGreaterThanOrEqual(review.conversationBytes!);
    return { file, importId: idSchema('imp').parse(review.importId) };
  };
  try {
    const a = await selected();
    await h.api.importDiscard({ importId: a.importId }, LOCAL);
    expect(existsSync(a.file)).toBe(false);
    expect(held).toBe(0);
    const b = await selected();
    h.clock.advance(REVIEW_TTL);
    h.transfer.maintain();
    expect(existsSync(b.file)).toBe(false);
    expect(held).toBe(0);
    const c = await selected();
    h.transfer.close();
    expect(existsSync(c.file)).toBe(false);
    expect(held).toBe(0);
    const next = h.start();
    await expect(
      next.service.importCommit(accept(c.importId, 'Restored'), LOCAL),
    ).rejects.toMatchObject({ code: 'import.expired' });
    next.close();
  } finally {
    leases.mockRestore();
  }
});

it('rejects an oversized title even when its prefix trims to a valid title', async () => {
  const id = await owner('Archived');
  const { id: conversationId } = conversation(id, 'Plain');
  h.db.conn
    .prepare('update conversations set title=? where id=?')
    .run('a'.repeat(120) + ' b', conversationId);
  const { job, reviews } = await add([id], await snapshot());
  expect(job?.status).toBe('failed');
  expect(reviews).toHaveLength(0);
  expect(readdirSync(join(h.dataDir, 'tmp', 'imports'))).toEqual([]);
});

it('R5503: a slow computer writes a long history in short pieces, and nobody sees it before its agent', async () => {
  const id = await owner('Prior');
  const { session, id: from } = conversation(id, 'Long');
  h.db.write(({ conn }) => {
    const insert = conn.prepare(
      `insert into messages(id,session_id,conversation_id,ord,author_kind,blocks,status,first_seq,last_seq,created_at,updated_at)
 values(?,?,?,?,'user',?,'complete',1,1,0,0)`,
    );
    for (let ord = 2; ord <= 20; ord += 1)
      insert.run(
        h.ids.next('msg'),
        session,
        from,
        ord,
        JSON.stringify([{ type: 'text', markdown: 'Line ' + ord }]),
      );
  });
  const { reviews } = await add([id], await snapshot());
  const choice = accept(reviews[0]!.importId, 'Second');
  const { conn } = h.db;
  const seen = conn
    .prepare("select count(*) from conversations where origin='import' and deleted_at is null")
    .pluck();
  const written = conn
    .prepare('select count(*) from messages where copied_from_id is not null')
    .pluck();
  let pieces: number[] = [];
  let rows = 0;
  let failAt = 12;
  // Each message takes two milliseconds on this computer.
  h.db.observe({
    elapsed: () => 0,
    statement: (sql) => {
      if (!/insert into messages/i.test(sql)) return;
      rows += 1;
      h.clock.advance(2);
      if (rows === failAt) throw new Error('the disk is gone');
    },
    transaction: () => {
      if (rows) pieces.push(rows);
      rows = 0;
      failAt -= pieces.at(-1) ?? 0;
      if (written.get() !== 20 || !seen.get()) expect(seen.get()).toBe(0);
    },
  });
  await expect(h.api.importCommit(choice, LOCAL)).rejects.toThrow('the disk is gone');
  expect(pieces.length).toBeGreaterThan(2);
  expect(written.get()).toBe(0);
  expect(conn.prepare('select count(*) from agents').pluck().get()).toBe(1);

  failAt = -1;
  pieces = [];
  rows = 0;
  const both = await Promise.allSettled([
    h.api.importCommit(choice, LOCAL),
    h.api.importCommit(choice, LOCAL),
  ]);
  h.db.observe(undefined);
  expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  expect(Math.max(...pieces)).toBe(2);
  expect(written.get()).toBe(20);
  expect(seen.get()).toBe(1);
  expect(conn.prepare('select count(*) from agents').pluck().get()).toBe(2);
});
