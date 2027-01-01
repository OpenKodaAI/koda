import type { Agent } from '@koda/contracts/entities/agent';
import type { MessageEntity } from '@koda/contracts/entities/message';
import type { MockContext } from '../handlers/types';
import type { ConversationLog } from '../simulator/sessions';
import { sessionView } from '../handlers/history';
import { newConversation } from '../seed';
import type { MockFile } from './files';

type FileCopy = MockFile & { blobId: string; mime: string };
type Line = { message: MessageEntity; files: FileCopy[]; ord: number };
interface ArchiveSession {
  source: string;
  parent?: string;
  lines: Line[];
}
export interface ArchiveConversation {
  title: string;
  source: string;
  parent: string | null;
  sessions: ArchiveSession[];
}

function copyLine({ state }: MockContext, message: MessageEntity, ord: number): Line {
  const files: FileCopy[] = [];
  const attachments = message.attachments?.flatMap((file) => {
    if (!file.blobId) return [];
    const bytes = state.files.blobs.get(file.blobId)?.bytes;
    if (!bytes) return [];
    files.push({ name: file.name, bytes, mime: file.mime, blobId: file.blobId });
    return [{ ...file, url: 'koda-blob://' + file.blobId }];
  });
  // Replaying a saved control, tool call or external preview could turn an
  // archived instruction back into a live action.
  const blocks = message.blocks.filter(
    (b) => b.type === 'text' || b.type === 'code' || b.type === 'diff',
  );
  return {
    ord,
    message: {
      id: message.id,
      conversationId: message.conversationId,
      createdAt: message.createdAt,
      author: message.author,
      blocks,
      replyToId: message.replyToId,
      attachments,
    },
    files,
  };
}
function copySessions(ctx: MockContext, log: ConversationLog): ArchiveSession[] {
  const sessions = new Map<string, ArchiveSession>();
  for (const { id } of [...log.closed, sessionView(log)])
    sessions.set(id, { source: id, parent: log.parents.get(id), lines: [] });
  for (const { message, sessionId, ord } of log.messages) {
    if (
      message.status === 'deleted' ||
      message.status === 'superseded' ||
      message.branch === 'rewound'
    )
      continue;
    sessions.get(sessionId)?.lines.push(copyLine(ctx, message, ord));
  }
  return Array.from(sessions.values());
}

export function histories(ctx: MockContext, id: string): ArchiveConversation[] {
  return Array.from(ctx.state.conversations.values())
    .filter((c) => c.leadAgentId === id)
    .map((c) => ({
      source: c.id,
      parent: c.parentConversationId,
      title: c.title,
      sessions: copySessions(ctx, ctx.sim.sessions.log(c.id)),
    }));
}
function beginHistory(
  ctx: MockContext,
  log: ConversationLog,
  parent?: ConversationLog['sessionId'],
) {
  if (log.events.length) {
    log.closed.push(sessionView(log));
    log.archived.set(log.sessionId, log.events);
    log.events = [];
    log.sessionId = ctx.kernel.newId('ses');
  }
  log.reason = 'import';
  log.tainted.add(log.sessionId);
  if (parent) log.parents.set(log.sessionId, parent);
  ctx.sim.sessions.append(
    log,
    'session.opened',
    {
      reason: 'import',
      seed: parent ? 'inherit' : 'empty',
      ...(parent ? { parentSessionId: parent } : {}),
    },
    null,
  );
}

function restoreLines(
  ctx: MockContext,
  log: ConversationLog,
  agentId: Agent['id'],
  sessions: ArchiveSession[],
) {
  const ids = new Map(
    sessions.flatMap((group) =>
      group.lines.map(({ message }) => [message.id, ctx.kernel.newId('msg')] as const),
    ),
  );
  const mapped = new Map<string, ConversationLog['sessionId']>();
  for (const session of sessions) {
    beginHistory(ctx, log, session.parent ? mapped.get(session.parent) : undefined);
    mapped.set(session.source, log.sessionId);
    for (const { message, files, ord } of session.lines) {
      const author =
        message.author.kind === 'agent' ? { kind: 'agent' as const, agentId } : message.author;
      const saved = ctx.sim.sessions.addMessage(
        log,
        author,
        message.blocks,
        {
          id: ids.get(message.id)!,
          status: 'complete',
          createdAt: message.createdAt,
          replyToId: message.replyToId ? ids.get(message.replyToId) : undefined,
          attachments: message.attachments,
        },
        undefined,
        { ord, source: message.id },
      );
      for (const file of files) ctx.state.files.store(file, saved.id);
    }
    ctx.sim.sessions.append(log, 'session.closed', { reason: 'import' }, null);
  }
}

export function restoreHistory(
  ctx: MockContext,
  agentId: Agent['id'],
  archives: ArchiveConversation[],
) {
  const mapped = new Map(
    archives.map((archive) => [archive.source, ctx.kernel.newId('cnv')] as const),
  );
  for (const archive of archives) {
    const id = mapped.get(archive.source)!,
      at = ctx.kernel.iso();
    const conversation = newConversation(id, at, {
      kind: 'session',
      origin: 'import',
      status: 'archived',
      archivedAt: at,
      permissionMode: 'ask',
      parentConversationId: archive.parent ? (mapped.get(archive.parent) ?? null) : null,
      title: archive.title,
      leadAgentId: agentId,
      agentIds: [agentId],
    });
    ctx.state.putConversation(conversation, true);
    const log = ctx.sim.sessions.log(id);
    restoreLines(ctx, log, agentId, archive.sessions);
    const last = log.messages.at(-1)?.message;
    if (last)
      ctx.state.putConversation({
        ...conversation,
        lastMessageId: last.id,
        lastMessageAt: last.createdAt,
      });
  }
}
