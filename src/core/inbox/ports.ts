import type * as z from 'zod';
import type {
  InboxCounts,
  InboxFilter,
  InboxItem,
  InboxVariant,
} from '@koda/contracts/entities/inbox';
import type { EventPayload } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import type { MessageParamsSchema } from '@koda/contracts/schemas/error';
import type { InboxListInputSchema } from '@koda/contracts/rpc/search';
import type { CommandResult, WriteTx } from '../db';
import type { NewInboxItem } from './item-input';
import type { ApprovalLookup, DeferredLookup } from './rows';

/**
 * Ports of the inbox (L25 §2.2, §3, §4.1, §5.4–§5.7). M1 is the shell: the table, the seven
 * procedures and the write port; no event produces items until M7 (inbox consumer, needs-you
 * projection, notifications).
 */

export type { NewInboxItem } from './item-input';

type MessageParams = z.output<typeof MessageParamsSchema>;

/** The write port M7's producers use (the `inbox` consumer). Keys, never sentences (AC 17). */
export interface InboxWriter {
  /**
   * Inserts an unread item, or coalesces it into the unread, awake item with the same
   * `coalesceKey` (L25 §5.5: `count + 1`, and the item is about the newest occurrence). Writes in
   * `tx` when given.
   */
  add(item: NewInboxItem, tx?: WriteTx): { id: string; coalesced: boolean };
}

/** Which items a resolution closes (L25 §4.1). */
export type InboxMatch =
  | { approvalId: string }
  | { reconnectHref: string }
  | { needsYouKey: string }
  | { coalesceKey: string }
  /** Form items of a run: `coalesce_key` `input:<run>:<waitSeq>`. */
  | { formsOfRun: string }
  /** Failures of a needs-you key that say something else than its subject says `now`. */
  | { outdated: string; now: InboxVariant | null }
  /** Items that open this page, or something on it, and ask for nothing (L25 §5.6). */
  | { page: string }
  /** Items of a needs-you key whose row is gone. */
  | { orphans: true };

/** The write port that closes items when the thing they ask about is gone (L25 §4.1). */
export interface InboxResolver {
  /**
   * Writes the open item of `coalesceKey` again when there is less to say than before, without
   * news of it. Undefined when no item is open.
   */
  restate(item: NewInboxItem & { coalesceKey: string }, tx: WriteTx): string | undefined;
  /** The `coalesce_key` of every open item that starts with `prefix`. */
  openKeys(prefix: string, tx: WriteTx): string[];
  /** True when an item with this key was made at or after `since`, read or not. */
  seen(coalesceKey: string, since: number, tx: WriteTx): boolean;
  /**
   * Takes the matching items (read and snoozed too) out of the inbox in `tx`; a `decision` gets
   * `resolved_option_id = resolution` (the answer, `expired`, `closed`). Returns the ids closed.
   */
  resolve(match: InboxMatch, resolution: string, tx: WriteTx): string[];
}

/** An item as the notifications see it (L25 §5.9). */
export interface NoticeItem {
  id: string;
  kind: InboxItem['kind'];
  titleKey: string;
  titleParams: MessageParams;
  bodyKey?: string;
  bodyParams?: MessageParams;
  bodyText?: string;
  href: string;
  /** The latest occurrence. */
  at: number;
  /** Neither read nor put off. */
  unread: boolean;
}

/** What follows the inbox to announce its items (L25 §4.2). It sees every writer's items. */
export interface InboxNotices {
  /**
   * An item came up, or happened again, in `tx`. Answers true when the user is looking at what it
   * opens, so it is created read.
   */
  added(item: NoticeItem, tx: WriteTx): boolean;
  /** After the commit: these items changed. */
  changed(ids: readonly string[]): void;
  /** A focused window shows this route now. */
  visible(href: string): boolean;
}

/** What the notifications need from the inbox. */
export interface NoticeSource {
  attachNotices(notices: InboxNotices): void;
  notice(id: string): NoticeItem | undefined;
  /** Unread items that came up after `since`, oldest first. */
  unreadSince(since: number): NoticeItem[];
  markRead(ids: readonly string[], read: boolean): unknown;
  /** A window shows something else, or got or lost the focus (L25 §5.10). */
  looked(): void;
}

export type InboxListInput = z.output<typeof InboxListInputSchema>;

/** The `inbox.*` handlers' facade. */
export interface InboxService extends InboxWriter, InboxResolver, NoticeSource {
  /** `viewer` decides which decisions have options: a device answers fewer of them. */
  list(
    input: InboxListInput,
    viewer?: Principal,
  ): { items: InboxItem[]; nextCursor: string | null };
  counts(viewer?: Principal): InboxCounts;
  latest(count: number | undefined, viewer?: Principal): InboxItem[];
  markRead(ids: readonly string[], read: boolean): CommandResult<{ ok: true }>;
  markAllRead(filter: InboxFilter): CommandResult<{ ok: true }>;
  /** Takes the read items of a filter out of the inbox. */
  clear(filter: InboxFilter): CommandResult<{ ok: true }>;
  snooze(id: string, until: string | undefined): CommandResult<{ until: string }>;
  unsnooze(id: string): CommandResult<{ ok: true }>;
  /**
   * Switches `needs-you` filtering and counting to the projection (L25 §5.4, §5.7), once the
   * `needs_you` consumer runs (M3). Until then the M1 definition (unread decisions and reviews).
   * `approvals` gives a decision its options, as the viewer may give them,
   * and `deferred` gives an item the call of a host that it is about.
   */
  attachNeedsYou(approvals?: ApprovalLookup, deferred?: DeferredLookup): void;
  /** The daily retention (L25 §2.2). Returns how many items went. */
  prune(): number;
  /** Arms the wake-up of snoozed items (a feed row when one wakes). */
  start(): void;
  stop(): void;
}

/** Bus-only events of the inbox (L25 §3.4). */
export interface InboxEvents {
  emit<N extends 'inbox.changed' | 'inbox.item_created'>(name: N, payload: EventPayload<N>): void;
}
