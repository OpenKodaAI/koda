import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import { POLL, upload, type Desktop } from './m4-fixture';

const text = 'Sextant readings from the aurora expedition.';
const name = 'sextant.txt';
const tmp = (t: Desktop) => join(dirname(t.db.name), 'tmp');
const reviewDir = (t: Desktop, id: string) => join(tmp(t), 'imports', id);

async function indexed(t: Desktop, id: string) {
  await expect
    .poll(async () => {
      t.clock.advance(0);
      return (await t.client.knowledge.get({ id })).status;
    }, POLL)
    .toBe('indexed');
}

export async function addLogbook(t: Desktop, agentId: string) {
  const note = await upload(t.client, name, Buffer.from(text));
  const { value } = await t.client.knowledge.addFiles({ agentId, uploads: [note] });
  await indexed(t, value.items[0]!.id);
  return note.blobId;
}

export function closedReview(t: Desktop, id: string, state: 'committed' | 'discarded') {
  expect(existsSync(reviewDir(t, id))).toBe(false);
  expect(readdirSync(tmp(t)).filter((n) => n.startsWith('agent-source-'))).toEqual([]);
  expect(
    t.db
      .prepare('select state,staging_dir,client_id,job_id,review from agent_imports where id=?')
      .get(id),
  ).toEqual({ state, staging_dir: '', client_id: '', job_id: null, review: '{}' });
  expect(
    t.db
      .prepare(
        "select 1 from blob_refs where owner_id glob 'agent-import:*' or owner_id glob 'review:*'",
      )
      .get(),
  ).toBeUndefined();
}

function snapshot(t: Desktop) {
  return Object.fromEntries(
    [
      'agents',
      'agent_storage_usage',
      'agent_instruction_versions',
      'conversations',
      'sessions',
      'session_events',
      'session_taint',
      'messages',
      'message_attachments',
      'knowledge_items',
      'knowledge_chunks',
      'runs',
      'approvals',
      'agent_inputs',
    ].map((table) => [
      table,
      t.db
        .prepare('select count(*) from ' + table)
        .pluck()
        .get(),
    ]),
  );
}

export async function rollbackDuringReplay(
  t: Desktop,
  importId: string,
  commit: () => Promise<unknown>,
  blobIds: string[],
  phase: 'same' | 'next',
) {
  const before = snapshot(t);
  const path = join(reviewDir(t, importId), 'conversations', '0.json');
  const bytes = readFileSync(path);
  const offset = bytes.indexOf('Archived reply');
  const question = bytes.indexOf('Archived question');
  expect(question).toBeGreaterThan(0);
  expect(offset).toBeGreaterThan(question);
  for (const id of blobIds) {
    expect(
      t.db.prepare('select owner_kind from blob_refs where blob_id=?').pluck().all(id),
    ).toEqual(['export']);
  }
  Buffer.from('Modified reply').copy(bytes, offset);
  let writes = 0;
  // Fire after verification, inside the real writer. The replacement is valid JSON
  // with equal byte length, so even a reader seeing the expected length must refuse it.
  t.db.function('change_reply', () => {
    writes++;
    writeFileSync(path, bytes);
    return 1;
  });
  const target =
    phase === 'same'
      ? 'message_attachments'
      : "sessions when new.opened_reason='import' and exists(select 1 from sessions where opened_reason='import' and conversation_id<>new.conversation_id)";
  t.db.exec(
    `create temp trigger change_later after insert on ${target} begin select change_reply(); end`,
  );
  try {
    await expect(commit()).rejects.toMatchObject({ code: 'import.invalid' });
  } finally {
    t.db.exec('drop trigger temp.change_later');
  }
  expect(writes).toBe(1);
  expect(t.db.inTransaction).toBe(false);
  expect(snapshot(t)).toEqual(before);
  expect(
    t.db
      .prepare("select 1 from knowledge_chunks_fts where knowledge_chunks_fts match 'sextant'")
      .get(),
  ).toBeUndefined();
  closedReview(t, importId, 'discarded');
  await expect(commit()).rejects.toMatchObject({ code: 'import.expired' });
  expect((await t.client.agents.importReviews({})).items).toEqual([]);
  expect(
    t.db.prepare("select 1 from jobs where dedup_key glob 'knowledge:*'").get(),
  ).toBeUndefined();
  for (const blobId of blobIds) {
    expect(t.db.prepare('select owner_kind from blob_refs where blob_id=?').all(blobId)).toEqual(
      [],
    );
    await expect(t.client.blobs.read({ blobId, offset: 0, length: 1 })).rejects.toMatchObject({
      code: 'blob.forbidden',
    });
  }
}

export async function checkLogbook(t: Desktop, agentId: string) {
  const items = await t.client.knowledge.list({ agentId });
  expect(items).toMatchObject([{ agentId, name, untrusted: true }]);
  const itemId = items[0]!.id;
  await indexed(t, itemId);
  const ids = t.db.prepare('select id from knowledge_chunks where item_id=?').pluck().all(itemId);
  expect(ids).toHaveLength(1);
  expect(
    t.db
      .prepare("select rowid from knowledge_chunks_fts where knowledge_chunks_fts match 'sextant'")
      .pluck()
      .all(),
  ).toEqual(ids);
  const chunk = await t.client.knowledge.chunk({ itemId, chunk: Number(ids[0]) });
  expect(chunk.text).toBe(text);
  // Charge one uploaded file and its indexed text. Copied audio is not a bridge attachment.
  const bytes = Buffer.byteLength(text) + Buffer.byteLength(chunk.text);
  expect(
    t.db
      .prepare('select knowledge_bytes, artifacts_bytes from agent_storage_usage where agent_id=?')
      .get(agentId),
  ).toEqual({ knowledge_bytes: bytes, artifacts_bytes: 0 });
  const usage = await t.client.agents.storage({ id: agentId });
  expect(usage.breakdown).toEqual({ artifacts: 0, knowledge: bytes, cache: 0, memory: 0 });
  expect(usage.usedBytes).toBe(usage.breakdown.knowledge);
  expect((await t.client.agents.get({ id: agentId })).storage.usedBytes).toBe(usage.usedBytes);
  return { itemId, chunk: ids[0], usage: usage.breakdown };
}

export async function indexedReplies(t: Desktop) {
  const { groups } = await t.client.search.query({ q: 'Archived reply', scope: 'messages' });
  return groups
    .flatMap((g) => g.items)
    .map((h) => h.entityId)
    .sort();
}
