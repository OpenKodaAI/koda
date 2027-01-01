import { expect, it } from 'vitest';
import { migratedTestDb, seedSession } from '../../db/testing';
import { sessionBlobs } from './runner-web';

it('L14 §2: the tool media resolver follows an image slot only while its exact session can read it', ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const { db, ids } = t;
  const { conversationId, sessionId } = seedSession(db, ids);
  const blobId = 'blb_' + 'e'.repeat(64);
  const messageId = ids.next('msg');
  const images = [{ id: 'p', src: 'koda-blob://' + blobId, alt: 'Example', width: 1, height: 1 }];
  db.write(({ conn }) => {
    conn
      .prepare("INSERT INTO blobs(id,size_bytes,mime,created_at) VALUES(?,17,'image/png',0)")
      .run(blobId);
    conn
      .prepare(
        `INSERT INTO messages(id,conversation_id,session_id,ord,author_kind,status,blocks,text,first_seq,last_seq,created_at,updated_at)
    VALUES(?,?,?,1,'user','complete',?,'',1,1,0,0)`,
      )
      .run(messageId, conversationId, sessionId, JSON.stringify([{ type: 'images', images }]));
    conn
      .prepare(
        "INSERT INTO blob_refs(blob_id,owner_kind,owner_id,created_at) VALUES(?,'image_block',?,0)",
      )
      .run(blobId, messageId + ':0');
  });
  const allows = sessionBlobs(db);
  expect(allows(blobId, sessionId)).toBe(true);
  expect(allows(blobId, ids.next('ses'))).toBe(false);
  const change = db.conn.prepare('UPDATE messages SET status=? WHERE id=?');
  change.run('superseded', messageId);
  expect(allows(blobId, sessionId)).toBe(false);
  change.run('complete', messageId);
  expect(allows(blobId, sessionId)).toBe(true);
  db.conn.prepare("UPDATE messages SET blocks='[]' WHERE id=?").run(messageId);
  expect(allows(blobId, sessionId)).toBe(false);
});
