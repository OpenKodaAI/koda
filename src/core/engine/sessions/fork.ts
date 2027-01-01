import { CONVERSATION_LIMITS } from '@koda/contracts/entities/conversation';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import { appendMessage, nextOrd } from '../messages/append';
import { stillWork } from '../messages/still';
import { authorOf, requireMessage, type MessageRow } from '../messages/rows';
import type { EngineCtx } from '../runs/context';
import { requireConversation } from './maintenance';
import { openSession, readSession } from './sessions';

/**
 * `conversations.fork` (L06 §5.6). The fork point is a `complete` message on the current branch;
 * the new conversation (`origin = 'fork'`) gets a first session (`fork`, seed `copy`) holding a
 * copy of the model-visible history up to that point with new ids (`copiedFromId` kept),
 * reactions and remapped `replyToId`, then a `forked-from` notice. The copy is the fork's own: a
 * later purge of the source changes nothing (criterion 23). The source session's taint is copied
 * (R56). Copying runs in one transaction at M3 (`copy_state` is `copying` until it commits).
 */

/** The sessions whose messages the source's model sees: the holder and its `inherit`/`handoff` parents. */
function visibleSessions(ctx: EngineCtx, tx: WriteTx, holder: string): string[] {
  const out: string[] = [];
  let session = readSession(tx, holder);
  while (session && !out.includes(session.id)) {
    out.push(session.id);
    const next =
      session.seed === 'inherit'
        ? session.parent_session_id
        : session.seed === 'handoff'
          ? session.predecessor_session_id
          : null;
    session = next ? readSession(tx, next) : undefined;
  }
  void ctx;
  return out;
}

const COPIED_COLUMNS = `id, conversation_id, session_id, ord, run_id, author_kind, author_agent_id,
  status, branch, version_of, copied_from_id, blocks, notice, reply_to_id, text, first_seq,
  last_seq, created_at, updated_at`;

type CopiedMessage = MessageRow & { imported: number | null };

function copyHistory(
  ctx: EngineCtx,
  tx: WriteTx,
  rows: CopiedMessage[],
  {
    sessionId,
    id,
    imported,
    principal,
  }: { sessionId: string; id: string; imported: boolean; principal: Principal },
) {
  const remap = new Map<string, string>();
  for (const row of rows) {
    const messageId = ctx.ids.next('msg');
    remap.set(row.id, messageId);
    const replyTo = row.reply_to_id ? remap.get(row.reply_to_id) : undefined;
    appendMessage(
      ctx.log,
      tx,
      sessionId,
      {
        messageId,
        ord: nextOrd(tx, id),
        author: authorOf(row),
        blocks: (JSON.parse(row.blocks) as MessageBlockEntity[]).map((block) =>
          block.type === 'work' ? stillWork(block) : block,
        ),
        copiedFromId: row.id,
        ...(row.imported === 1 || imported ? { imported: true as const } : {}),
        ...(replyTo ? { replyToId: replyTo } : {}),
        ...(row.notice ? { notice: JSON.parse(row.notice) as Record<string, unknown> } : {}),
      },
      principal,
    );
    ctx.attachments?.copy(tx, row.id, messageId);
    const reactions = tx.conn
      .prepare(
        'select emoji, actor from message_reactions where message_id = ? order by created_at',
      )
      .all(row.id) as { emoji: string; actor: string }[];
    for (const r of reactions) {
      ctx.log.append(tx, sessionId, {
        type: 'reaction.set',
        principal,
        messageId,
        payload: { messageId, emoji: r.emoji, actor: r.actor, on: true },
      });
    }
  }
}
type ForkInput = { fromMessageId: string; title?: string | undefined };

export async function fork(ctx: EngineCtx, input: ForkInput, principal: Principal) {
  const point = requireMessage(ctx.db, input.fromMessageId);
  const source = requireConversation(ctx.db, point.conversation_id);
  if (!source.worktree_id) return copyFork(ctx, input, principal, null, null);
  if (!ctx.git) throw new KodaError('code.worktree_not_found');
  return ctx.git.fork(source.worktree_id, point.id, (id) =>
    copyFork(ctx, input, principal, source.worktree_id, id),
  );
}

function copyFork(
  ctx: EngineCtx,
  input: ForkInput,
  principal: Principal,
  original: string | null,
  worktreeId: string | null,
) {
  return ctx.db.write((tx) => {
    const point = requireMessage(tx, input.fromMessageId);
    if (point.status !== 'complete' || point.branch !== 'current') {
      throw new KodaError('fork.invalid_point', { params: { messageId: input.fromMessageId } });
    }
    if (requireConversation(tx, point.conversation_id).worktree_id !== original)
      throw new KodaError('fork.invalid_point', { params: { messageId: point.id } });
    const source = tx.conn
      .prepare('select * from conversations where id = ?')
      .get(point.conversation_id) as Record<string, string | number | null>;
    const id = ctx.ids.next('cnv');
    const now = ctx.clock.now();
    const suffix = ' (fork)';
    const title =
      input.title ??
      String(source['title'])
        .slice(0, CONVERSATION_LIMITS.titleMax - suffix.length)
        .replace(/[\uD800-\uDBFF]$/, '') + suffix;
    tx.conn
      .prepare(
        `insert into conversations (id, kind, title, title_source, tag, lead_agent_id, origin,
           parent_conversation_id, forked_from_message_id, model_id, provider_connection_id,
           effort, permission_mode, auto_compact, created_at, updated_at,worktree_id, host_id)
         values (?, ?, ?, ?, ?, ?, 'fork', ?, ?, ?, ?, ?, ?, ?, ?, ?,?, ?)`,
      )
      .run(
        id,
        source['kind'],
        title,
        input.title ? 'user' : 'derived',
        source['tag'],
        source['lead_agent_id'],
        point.conversation_id,
        point.id,
        source['model_id'],
        source['provider_connection_id'],
        source['effort'],
        source['permission_mode'],
        source['auto_compact'],
        now,
        now,
        worktreeId,
        source['host_id'],
      );
    ctx.record(
      tx,
      'conversation.created',
      { conversationId: id, kind: String(source['kind']) },
      principal,
      {
        kind: 'conversation',
        id,
      },
    );
    const holder = point.session_id;
    const sessionId = openSession(ctx, tx, {
      conversationId: id,
      reason: 'fork',
      seed: 'copy',
      local: true,
      principal,
      copiedFrom: {
        conversationId: point.conversation_id,
        sessionId: holder,
        upToSeq: readSession(tx, holder)?.last_seq ?? 0,
      },
      taintFrom: holder,
    });
    const rows = tx.conn
      .prepare(
        `select ${COPIED_COLUMNS},(select json_extract(e.payload,'$.imported')
           from session_events e where e.session_id=messages.session_id and e.seq=messages.first_seq
           and e.type='message.created') imported from messages
          where session_id in (select value from json_each(?)) and ord <= ?
            and branch = 'current' and status in ('complete', 'stopped', 'failed', 'steered')
          order by ord`,
      )
      .all(JSON.stringify(visibleSessions(ctx, tx, holder)), point.ord) as CopiedMessage[];
    copyHistory(ctx, tx, rows, {
      sessionId,
      id,
      imported: source['origin'] === 'import',
      principal,
    });
    ctx.compactions?.inherit(tx, holder, sessionId, point.last_seq);
    appendMessage(
      ctx.log,
      tx,
      sessionId,
      {
        messageId: ctx.ids.next('msg'),
        ord: nextOrd(tx, id),
        author: { kind: 'system' },
        blocks: [],
        notice: {
          kind: 'run',
          key: 'run.notice.forked_from',
          params: { title: String(source['title']) },
        },
      },
      principal,
    );
    tx.conn
      .prepare(
        `update sessions set copy_state = 'done',
           host_id = (select host_id from sessions where id = ?) where id = ?`,
      )
      .run(holder, sessionId);
    if (worktreeId)
      ctx.feed.append(tx, [{ topic: 'worktrees', entityId: worktreeId, op: 'upsert' }]);
    tx.afterCommit(() => ctx.poke());
    return { conversationId: id, changeSeq: ctx.touch(tx, id) };
  });
}
