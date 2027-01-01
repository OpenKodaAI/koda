import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import type { IdGenerator } from '../kernel';
import {
  MAX_BLOCKS,
  MAX_HISTORY_BLOCKS_BYTES,
  invalidHistory,
  prepareHistory,
  type OwnerCheck,
  type PreparedHistory,
} from './history-data';

type Conversation = PreparedHistory['conversation'];
type Session = PreparedHistory['sessions'][number];
type Location = { row: number; source: string; offset: number; bytes: number; hash: Buffer };
export type HistoryRead = (offset: number, length: number) => Buffer;
export type HistoryFile = (index: number, consume: (read: HistoryRead) => void) => void;

const digest = (data: Buffer) => createHash('sha256').update(data).digest();

/** Only identifiers and coordinates live here. An anonymous, file-backed database lets
 * the index spill without trusting paths or tables supplied by the package. */
function coordinates() {
  const db = new Database('');
  try {
    db.pragma('cache_size = -512');
    db.pragma('trusted_schema = OFF');
    db.exec(`CREATE TABLE entries(source TEXT PRIMARY KEY, target TEXT NOT NULL CHECK(target<>source), owner TEXT,
      parent TEXT, offset INTEGER, bytes INTEGER, hash BLOB) STRICT;
      CREATE INDEX children ON entries(owner)`);
    return {
      db,
      insert: db.prepare('INSERT INTO entries VALUES(?,?,?,?,?,?,?)'),
      target: db.prepare<[string], string>('SELECT target FROM entries WHERE source=?').pluck(),
      member: db.prepare('SELECT 1 FROM entries WHERE source=? AND owner=?'),
      late: db.prepare(`SELECT 1 FROM entries s JOIN entries p ON p.source=s.parent
       WHERE s.owner=? AND p.owner=s.owner AND p.rowid>=s.rowid LIMIT 1`),
      sessions: db.prepare<[string], { id: Session['id']; parent: Session['id'] | null }>(
        'SELECT source id, parent FROM entries WHERE owner=? ORDER BY rowid',
      ),
      rows: db.prepare<[string, number], Location>(
        'SELECT rowid row,source,offset,bytes,hash FROM entries WHERE owner=? AND rowid>? ORDER BY rowid',
      ),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function createHistoryIndex(ids: IdGenerator) {
  const index = coordinates();
  const conversations: Conversation[] = [];
  let lastOrd = -1;
  function addSession(c: Conversation, value: unknown) {
    const [session] = prepareHistory({ conversation: c, sessions: [value], messages: [] }).sessions;
    if (!session) invalidHistory();
    index.insert.run(
      session.id,
      ids.next('ses'),
      c.id,
      session.parentSessionId ?? null,
      null,
      null,
      null,
    );
    return session;
  }
  function* sessions(c: Conversation) {
    for (const { id, parent } of index.sessions.iterate(c.id)) {
      yield { id, ...(parent ? { parentSessionId: parent } : {}) };
    }
  }
  /** The messages after this row, each with its own row, so that a later call can go on. */
  function* messages(
    c: Conversation,
    id: string,
    read: HistoryRead,
    copied: ReadonlySet<string>,
    after = 0,
  ) {
    for (const row of index.rows.iterate(id, after)) {
      const data = read(row.offset, row.bytes);
      if (!digest(data).equals(row.hash)) invalidHistory();
      const prepared = prepareHistory({
        conversation: c,
        sessions: [{ id }],
        messages: [JSON.parse(data.toString('utf8'))],
      });
      const message = prepared.messages[0];
      if (
        !message ||
        message.id !== row.source ||
        prepared.blobIds.some((blob) => !copied.has(blob))
      )
        invalidHistory();
      yield { row: row.row, message };
    }
  }
  return {
    conversations,
    maxBlocks: MAX_BLOCKS,
    maxBlocksBytes: MAX_HISTORY_BLOCKS_BYTES,
    get: (id: string) => index.target.get(id),
    addConversation(raw: unknown) {
      const c = prepareHistory({ conversation: raw, sessions: [], messages: [] }).conversation;
      conversations.push(c);
      index.insert.run(c.id, ids.next('cnv'), null, null, null, null, null);
      lastOrd = -1;
      return c;
    },
    addSession,
    finishSessions(c: Conversation, empty: boolean) {
      if (index.late.get(c.id)) invalidHistory();
      if (empty) addSession(c, { id: ids.next('ses') });
    },
    addMessage(
      c: Conversation,
      sessionId: string,
      value: unknown,
      offset: number,
      owns: OwnerCheck,
    ) {
      if (!index.member.get(sessionId, c.id)) invalidHistory();
      const prepared = prepareHistory(
        { conversation: c, sessions: [{ id: sessionId }], messages: [value] },
        owns,
      );
      const message = prepared.messages[0];
      if (!message || message.ord === undefined || message.ord <= lastOrd) invalidHistory();
      lastOrd = message.ord;
      const data = Buffer.from(JSON.stringify(message));
      index.insert.run(
        message.id,
        ids.next('msg'),
        sessionId,
        null,
        offset,
        data.length,
        digest(data),
      );
      return { data, blobIds: prepared.blobIds };
    },
    sessions,
    messages,
    close: () => index.db.close(),
  };
}
export type HistoryIndex = ReturnType<typeof createHistoryIndex>;
