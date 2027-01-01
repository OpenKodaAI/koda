import * as z from 'zod';
import { CONVERSATION_LIMITS } from '@koda/contracts/entities/conversation';
import { UploadFlagsSchema } from '@koda/contracts/entities/uploads';
import type { HistoryIndex, PreparedHistory } from '../engine';
import { KodaError, toIso } from '../kernel';
import type { AgentArchiveSource } from '../storage';
import type { PackageFile } from './package-disk';
import { invalid } from './package-format';
import { hasTable } from './package-source';
import type { TransferContext } from './transfer-ports';

type Conn = AgentArchiveSource['conn'];

// SQLite text slicing may remove a suffix before validation. Return a non-text sentinel
// on overflow so the schema rejects it, including for optional ids. All names are literals.
function field(column: string, maxBytes = 30) {
  return `case when length(cast(${column} as blob))>${maxBytes} then 0 else ${column} end`;
}

function cleanNulls(row: unknown) {
  return Object.fromEntries(
    Object.entries(row as Record<string, unknown>).filter(([, v]) => v !== null),
  );
}

function readFiles(conn: Conn) {
  if (!hasTable(conn, 'message_attachments')) return () => [];
  const select =
    conn.prepare(`select ${field('name', 512 * 4)} name,${field('blob_id', 68)} blobId,${field('mime', 128 * 4)} mime,
 size_bytes sizeBytes,width,height,duration_ms durationMs,page_count pageCount,${field('flags', 65536)} flags
 from message_attachments where message_id=? order by ord limit 11`);
  return (id: string) =>
    select.all(id).map((value) => {
      const { flags, ...row } = cleanNulls(value);
      const parsed = UploadFlagsSchema.strip().safeParse(JSON.parse(String(flags)));
      if (!parsed.success) invalid();
      return { ...row, flags: parsed.data };
    });
}
const row = z.object({
  id: z.string(),
  sessionId: z.string(),
  ord: z.int(),
  kind: z.enum(['user', 'agent', 'system']),
  sender: z.string().nullable(),
  blocks: z.string(),
  replyToId: z.string().nullable(),
  created: z.int(),
});

function* messages(conn: Conn, conversationId: string, agentId: string, index: HistoryIndex) {
  if (!hasTable(conn, 'messages')) return;
  const attachments = readFiles(conn);
  const records =
    conn.prepare(`select ${field('id')} id,${field('session_id')} sessionId,ord,author_kind kind,
   ${field('author_agent_id')} sender, case when length(cast(blocks as blob))<=?
     then case when json_array_length(blocks)<=? then blocks end end blocks,
   ${field('reply_to_id')} replyToId,created_at created from messages
   where conversation_id=? and branch='current' and status not in ('deleted','superseded') order by ord`);
  for (const raw of records.iterate(index.maxBlocksBytes, index.maxBlocks, conversationId)) {
    const parsed = row.safeParse(raw);
    if (!parsed.success) invalid();
    const { id, sessionId, ord, kind, sender, blocks, replyToId, created } = parsed.data;
    const author = kind === 'agent' ? { kind, agentId: sender ?? agentId } : { kind };
    yield {
      id,
      conversationId,
      sessionId,
      ord,
      author,
      createdAt: toIso(created),
      blocks: JSON.parse(blocks) as unknown,
      attachments: attachments(id),
      ...(replyToId ? { replyToId } : {}),
    };
  }
}

function sessions(conn: Conn, id: string) {
  if (!hasTable(conn, 'sessions')) return [];
  return conn
    .prepare(
      `select ${field('id')} id,${field('parent_session_id')} parentSessionId from sessions where conversation_id=? order by created_at,rowid`,
    )
    .iterate(id);
}

function tooLarge(): never {
  throw new KodaError('import.too_large');
}

function listing(t: TransferContext, agentId: string, archive?: AgentArchiveSource) {
  if (!archive?.include.conversations) return [];
  const max = t.archives.AGENT_ARCHIVE_LIMITS.maxFiles;
  const rows = archive.conn
    .prepare(
      `select ${field('id')} id,${field('title', CONVERSATION_LIMITS.titleMax * 4)} title,
      ${field('parent_conversation_id')} parentConversationId,${field('forked_from_message_id')} forkedFromMessageId from conversations
     where deleted_at is null and lead_agent_id=? order by created_at,id limit ?`,
    )
    .all(agentId, max + 1);
  if (rows.length > max) tooLarge();
  return rows.map((source, i) => ({ name: 'conversations/' + i + '.json', size: 0, source }));
}

export function planHistory(
  t: TransferContext,
  files: readonly PackageFile[],
  agentId: string,
  archive?: AgentArchiveSource,
) {
  const entries = listing(t, agentId, archive);
  const base = files.reduce((n, f) => n + ('bytes' in f ? f.bytes.length : f.size), 0);
  const digests = new Set<string>();
  let bytes = 0,
    redacted = false;
  function charge(length: number) {
    bytes += length;
    if (!archive || base + bytes > archive.maxBytes) tooLarge();
  }
  function sanitize(value: unknown): unknown {
    const safe = JSON.stringify(value, (_, part: unknown) => {
      if (typeof part !== 'string') return part;
      const clean = t.redact(part);
      if (clean !== part) redacted = true;
      return clean;
    });
    return JSON.parse(safe);
  }
  return {
    entries,
    agentId,
    digests,
    sanitize,
    charge,
    get bytes() {
      return bytes;
    },
    get redacted() {
      return redacted;
    },
    blob(id: string) {
      if (!archive || digests.has(id)) return;
      charge(archive.blob(id).size);
      digests.add(id);
    },
  };
}

type Plan = ReturnType<typeof planHistory>;
type Conversation = PreparedHistory['conversation'];

function* objects(archive: AgentArchiveSource, plan: Plan, index: HistoryIndex, c: Conversation) {
  const { conn } = archive;
  const lookup = conn.prepare(
    'select 1 from blob_refs where owner_kind=? and owner_id=? and blob_id=?',
  );
  const refs = new Set<string>();
  let offset = 0;
  function part(value: string | Buffer) {
    const data = typeof value === 'string' ? Buffer.from(value) : value;
    plan.charge(data.length);
    offset += data.length;
    return data;
  }
  yield part('{"conversation":' + JSON.stringify(c) + ',"sessions":[');
  let separator = '';
  for (const raw of sessions(conn, c.id)) {
    const session = index.addSession(c, plan.sanitize(cleanNulls(raw)));
    yield part(separator + JSON.stringify(session));
    separator = ',';
  }
  index.finishSessions(c, !separator);
  yield part('],"messages":[');
  separator = '';
  for (const raw of messages(conn, c.id, plan.agentId, index)) {
    if (separator) yield part(separator);
    const { data, blobIds } = index.addMessage(
      c,
      raw.sessionId,
      plan.sanitize(raw),
      offset,
      (kind, owner, blob) => !!lookup.get(kind, owner, blob),
    );
    for (const blob of blobIds) {
      plan.blob(blob);
      refs.add(blob);
    }
    yield part(data);
    separator = ',';
  }
  yield part('],"blobIds":[');
  separator = '';
  for (const id of refs) {
    yield part(separator + JSON.stringify(id));
    separator = ',';
  }
  yield part(']}');
}

// Keep the JSON format, but give the event loop a turn between bounded writes.
// One large, already bounded message can occupy a batch on its own.
const WRITE_BYTES = 256 * 1024;
const WRITE_PARTS = 500;
export async function* historyChunks(
  archive: AgentArchiveSource,
  plan: Plan,
  index: HistoryIndex,
  source: unknown,
  reserve: (bytes: number) => void,
) {
  const c = index.addConversation(plan.sanitize(cleanNulls(source)));
  let parts: Buffer[] = [],
    size = 0;
  for (const piece of objects(archive, plan, index, c)) {
    parts.push(piece);
    size += piece.length;
    if (size < WRITE_BYTES && parts.length < WRITE_PARTS) continue;
    reserve(plan.bytes);
    yield Buffer.concat(parts, size);
    parts = [];
    size = 0;
  }
  if (size) {
    reserve(plan.bytes);
    yield Buffer.concat(parts, size);
  }
}
