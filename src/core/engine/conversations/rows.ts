import * as z from 'zod';
import {
  AutoCompactSchema,
  ConversationSchema,
  type AutoCompact,
  type Conversation,
} from '@koda/contracts/entities/conversation';
import { KodaError, toIso } from '../../kernel';
import { markerColumn, uncoveredKeys } from '../sessions/enforcement';

/** A `conversations` row as SQLite returns it (L06 §2.1, migration `…0500`). */
export interface ConversationRow {
  id: string;
  kind: string;
  title: string;
  title_source: string;
  tag: string | null;
  lead_agent_id: string | null;
  /** JSON array of the member ids, in member order (L19 §2.1). */
  member_ids: string;
  origin: string;
  parent_conversation_id: string | null;
  worktree_id: string | null;
  host_id: string | null;
  uncovered_rows: string;
  hidden: number;
  model_id: string | null;
  provider_connection_id: string | null;
  effort: string | null;
  permission_mode: string | null;
  auto_compact: string;
  status: string;
  archived_at: number | null;
  finished_at: number | null;
  pinned: number;
  muted: number;
  queue_state: string;
  preview: string;
  last_message_id: string | null;
  last_message_at: number | null;
  last_read_ord: number;
  unread_count: number;
  rev: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export const CONVERSATION_COLUMNS = `id, kind, title, title_source, tag, lead_agent_id, origin,
  parent_conversation_id, worktree_id, host_id, hidden, model_id, provider_connection_id, effort, permission_mode,
  auto_compact, status, archived_at, finished_at, pinned, muted, queue_state, preview,
  last_message_id, last_message_at, last_read_ord, unread_count, rev, created_at, updated_at,
  deleted_at, ${markerColumn('conversation')},
  (select json_group_array(agent_id) from (select m.agent_id from conversation_members m
     where m.conversation_id = conversations.id
     order by m.position, m.joined_at, m.agent_id)) as member_ids`;

/** `auto_compact` is stored as text: a keyword or a threshold `0.50`…`0.95` (L06 §2.1). */
export function autoCompactToColumn(value: AutoCompact): string {
  return typeof value === 'number' ? value.toFixed(2) : value;
}

export function autoCompactFromColumn(text: string): AutoCompact {
  const setting = AutoCompactSchema.safeParse(/^0\.\d\d$/.test(text) ? Number(text) : text);
  if (!setting.success) throw new KodaError('core.internal');
  return setting.data;
}

const MemberIdsSchema = z.array(z.string());

function memberIds(row: ConversationRow): string[] {
  const ids = MemberIdsSchema.parse(JSON.parse(row.member_ids));
  if (ids.length > 0) return ids;
  return row.lead_agent_id === null ? [] : [row.lead_agent_id];
}

const iso = (ms: number | null): string | null => (ms === null ? null : toIso(ms));

/**
 * Maps a stored row to the contract shape, validated: a row the schema refuses is corrupt data and
 * fails `core.internal` (never leaked as a half-valid DTO). A conversation without member rows has
 * its lead as the only member (L19 §2.1).
 */
export function toConversation(row: ConversationRow): Conversation {
  const markers = uncoveredKeys(row.uncovered_rows);
  const parsed = ConversationSchema.safeParse({
    ...(markers.length ? { notEnforced: markers } : {}),
    id: row.id,
    kind: row.kind,
    title: row.title,
    titleSource: row.title_source,
    tag: row.tag,
    agentIds: memberIds(row),
    leadAgentId: row.lead_agent_id,
    origin: row.origin,
    parentConversationId: row.parent_conversation_id,
    ...(row.worktree_id === null ? {} : { worktreeId: row.worktree_id }),
    ...(row.host_id === null ? {} : { hostId: row.host_id }),
    hidden: row.hidden === 1,
    modelId: row.model_id,
    providerConnectionId: row.provider_connection_id,
    effort: row.effort,
    permissionMode: row.permission_mode,
    autoCompact: autoCompactFromColumn(row.auto_compact),
    status: row.status,
    finishedAt: iso(row.finished_at),
    archivedAt: iso(row.archived_at),
    pinned: row.pinned === 1,
    muted: row.muted === 1,
    queueState: row.queue_state,
    preview: row.preview,
    lastMessageId: row.last_message_id,
    lastMessageAt: iso(row.last_message_at),
    unread: row.unread_count,
    rev: row.rev,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  });
  if (!parsed.success) {
    throw new KodaError('core.internal', { detail: `conversation row ${row.id} is invalid` });
  }
  return parsed.data;
}
