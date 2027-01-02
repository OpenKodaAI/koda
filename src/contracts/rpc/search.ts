import { oc } from '@orpc/contract';
import * as z from 'zod';
import { InboxCountsSchema, InboxFilterSchema, InboxItemSchema } from '../entities/inbox';
import {
  MESSAGE_MATCH_MAX,
  MessageMatchSchema,
  SEARCH_LIMIT_MAX,
  SEARCH_QUERY_MAX,
  SearchHomeSchema,
  SearchResultSchema,
  SearchScopeSchema,
} from '../entities/search';
import { defineTopics, type ProcedureMeta } from '../procedure-meta';
import { SEARCH_TOPICS } from '../topics';
import { idSchema } from '../schemas/ids';
import { CursorSchema, OkResultSchema, commandInput, commandResult, page } from './common';

/**
 * L25 M1 procedures (breakdown §2.2): `search.query` over agents and conversations, `search.rebuild`,
 * and the inbox shell; `search.inConversation` and `search.home` (M7), whose metadata is in
 * `team-meta.ts`. `needsYou.*` is in `live.ts`, `notifications.*` in `notifications.ts`. Every input is strict; error codes are listed per procedure, besides the
 * generic `rpc.*` ones every procedure may return (L01 §3.7).
 */

const NoInput = z.strictObject({});
const InboxItemId = idSchema('inb');

/** `inbox.list` page size (L25 §3.1). */
export const INBOX_LIST_LIMIT_MAX = 100;
export const INBOX_LIST_LIMIT_DEFAULT = 50;
/** `inbox.latest` count (L25 §3.1). */
export const INBOX_LATEST_MAX = 10;
export const INBOX_LATEST_DEFAULT = 5;
/** `inbox.markRead` ids per call (L25 §3.2). */
export const INBOX_MARK_READ_MAX = 500;
/** `inbox.snooze` range and default (L25 §3.2), checked by the Core against its clock. */
export const INBOX_SNOOZE = {
  defaultMs: 3 * 60 * 60 * 1000,
  minMs: 15 * 60 * 1000,
  maxMs: 7 * 24 * 60 * 60 * 1000,
} as const;

// ---------------------------------------------------------------------------------------------
// search.*

/**
 * L25 §3.1 `search.query`. `q` may start with a scope prefix (`@ #`, §5.1 rule 1). `limit` is per
 * group: default 5 without a scope (§5.1 rule 6); with a scope the Core returns up to `limit`
 * (default 50). Runs on a read worker (§7). Errors: none of its own.
 */
export const SearchQueryInputSchema = z.strictObject({
  q: z.string().min(1).max(SEARCH_QUERY_MAX),
  scope: SearchScopeSchema.optional(),
  limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional(),
});

export const query = oc.input(SearchQueryInputSchema).output(SearchResultSchema);

/** L25 §3.2 `search.rebuild` (local-only): drops and rebuilds `search_fts`/`search_titles_tri`. */
export const rebuild = oc.input(commandInput({})).output(OkResultSchema);

// ---------------------------------------------------------------------------------------------
// inbox.*

/**
 * L25 §3.1 `inbox.list`: sorted as §5.4 (unread by urgency then newest, read after); snoozed items
 * are excluded. `showRead` defaults to true. Errors: none of its own.
 */
export const InboxListInputSchema = z.strictObject({
  filter: InboxFilterSchema,
  showRead: z.boolean().optional(),
  cursor: CursorSchema.optional(),
  limit: z.number().int().min(1).max(INBOX_LIST_LIMIT_MAX).optional(),
});

export const list = oc
  .input(InboxListInputSchema)
  .output(page(InboxItemSchema, INBOX_LIST_LIMIT_MAX));

/** L25 §3.1 `inbox.counts` (§5.7). Errors: none of its own. */
export const counts = oc.input(NoInput).output(InboxCountsSchema);

/** L25 §3.1 `inbox.latest`: newest items for the status bar bell. Errors: none of its own. */
export const latest = oc
  .input(z.strictObject({ count: z.number().int().min(1).max(INBOX_LATEST_MAX).optional() }))
  .output(z.array(InboxItemSchema).max(INBOX_LATEST_MAX));

/**
 * L25 §3.2 `inbox.markRead`: sets or clears `read_at`. A pending `decision` stays unread (§4.1);
 * unknown ids are skipped. Errors: none of its own.
 */
export const markRead = oc
  .input(
    commandInput({
      ids: z.array(InboxItemId).min(1).max(INBOX_MARK_READ_MAX),
      read: z.boolean(),
    }),
  )
  .output(OkResultSchema);

/** L25 §3.2 `inbox.markAllRead`: every unread, unsnoozed item of the filter. Errors: none. */
export const markAllRead = oc
  .input(commandInput({ filter: InboxFilterSchema }))
  .output(OkResultSchema);

/** L25 §3.2 `inbox.clear`: the read items of the filter leave the inbox. Errors: none. */
export const clear = oc.input(commandInput({ filter: InboxFilterSchema })).output(OkResultSchema);

/**
 * L25 §3.2 `inbox.snooze`: `until` defaults to now + 3 h and must lie 15 min–7 days ahead; a
 * pending decision is clamped to its approval's expiry and the clamped `until` is returned (§4.1).
 * Errors: `inbox.snooze_range`, `rpc.not_found` (unknown item).
 */
export const snooze = oc
  .input(commandInput({ id: InboxItemId, until: z.iso.datetime().optional() }))
  .output(commandResult(z.object({ until: z.iso.datetime() })));

/** L25 §3.2 `inbox.unsnooze`: the item returns unread, without a notification (§4.1). Errors: `rpc.not_found`. */
export const unsnooze = oc.input(commandInput({ id: InboxItemId })).output(OkResultSchema);

// ---------------------------------------------------------------------------------------------

/**
 * L25 §3.1 `search.inConversation`: newest first. `sensitive`: the answer holds pieces of
 * messages. Errors: `conversation.not_found`.
 */
export const inConversation = oc
  .input(
    z.strictObject({
      conversationId: idSchema('cnv'),
      q: z.string().min(1).max(SEARCH_QUERY_MAX),
      cursor: CursorSchema.optional(),
      limit: z.int().min(1).max(MESSAGE_MATCH_MAX).optional(),
    }),
  )
  .output(page(MessageMatchSchema, MESSAGE_MATCH_MAX));

/** L25 §3.1 `search.home`: what waits for the user, most urgent first. Errors: none. */
export const home = oc.input(NoInput).output(SearchHomeSchema);

export const conversationSearch = { inConversation, home };

export const searchContract = {
  search: { query, rebuild },
  inbox: { list, counts, latest, markRead, markAllRead, clear, snooze, unsnooze },
};

/** Inputs are a few ids or a short query; `markRead` carries up to 500 ids. */
const SMALL_INPUT = 4_096;
const MARK_READ_INPUT = 65_536;

const inboxTopics = defineTopics<unknown>(() => ['inbox']);

/**
 * Metadata of every procedure above (L01 §3.2). Device scope: queries need `read` (L24 §5.6);
 * the inbox commands change only the user's own read and snooze state, which no L24 scope names,
 * so they take `read` as well (like `streams.ack`).
 */
export const searchMeta = {
  'search.query': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    heavy: true,
    topics: defineTopics<unknown>(() => SEARCH_TOPICS),
    maxInputBytes: SMALL_INPUT,
  },
  'search.rebuild': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
  },
  'inbox.list': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    topics: inboxTopics,
    maxInputBytes: SMALL_INPUT,
  },
  'inbox.counts': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    topics: inboxTopics,
    maxInputBytes: SMALL_INPUT,
  },
  'inbox.latest': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    topics: inboxTopics,
    maxInputBytes: SMALL_INPUT,
  },
  'inbox.markRead': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    idempotent: true,
    maxInputBytes: MARK_READ_INPUT,
  },
  'inbox.markAllRead': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
  },
  'inbox.clear': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.12',
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
  },
  'inbox.snooze': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    maxInputBytes: SMALL_INPUT,
  },
  'inbox.unsnooze': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
  },
} as const satisfies Record<string, ProcedureMeta>;

export type SearchProcedurePath = keyof typeof searchMeta;
