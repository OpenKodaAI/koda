import type * as z from 'zod';
import type { MessageMatch as DatedMatch, SearchResult } from '@koda/contracts/entities/search';
import type { Principal } from '@koda/contracts/principal';
import type { SearchQueryInputSchema } from '@koda/contracts/rpc/search';
import type { CommandResult, ReadDefinition } from '../db';

/**
 * Ports of the search module (L25 §2.1, §3, §5.1). M1 indexes agents and conversations, M3 adds
 * messages (L06 §5.19), M4 artifacts, M5 repositories and pulls, M7 tasks and automations.
 */

/** `search_docs.kind` values indexed so far (L25 §2.1). */
export type SearchDocKind =
  'agent' | 'conversation' | 'message' | 'artifact' | 'repo' | 'pull' | 'task' | 'automation';

/** What an owner returns for one entity (L25 §2.1); times are UTC ms. */
export interface SearchDocument {
  /** ≤ 300 chars (longer is cut). */
  title: string;
  /** ≤ 32 KB (longer is cut). */
  body: string;
  keywords: string;
  parentId: string | null;
  hidden: boolean;
  updatedAt: number;
}

/**
 * An owner's read port (L25 §2.1 `SearchSource.document`). The index follows the change feed:
 * a row of collection `topic` with an `entityId` re-reads `document(entityId)`, and `null` (the
 * entity is gone) removes the document. `entityIds` lists every live entity, for `search.rebuild`.
 * Owners read only their own tables.
 */
export interface SearchSource {
  kind: SearchDocKind;
  /** Bump when the indexed representation changes without an edit to the source entities. */
  readonly projectionVersion?: number;
  /**
   * The change-feed collection of the kind (`agents`, `conversations`; L01 §5.8), whose rows name
   * this kind's entities. `null` for a kind with no collection of its own (messages: the feed names
   * their conversation, artifacts: the feed names their agent).
   */
  topic: string | null;
  document(entityId: string): SearchDocument | null;
  entityIds(): Iterable<string>;
  /**
   * Entities of this kind whose document reads another collection's entity (a conversation's
   * keywords hold its lead agent's name): a feed row of `topic` re-reads these too. Absent = none.
   * `indexed` tells what the index has below a parent, for a source that has just started.
   */
  dependents?(topic: string, entityId: string, indexed: IndexedTimes): Iterable<string>;
}

/** The `updatedAt` of each document of the same kind whose parent this is, by entity. */
export type IndexedTimes = (parentId: string) => ReadonlyMap<string, number>;

/** The registry other modules add their sources to (wired in `core/api/compose.ts`). */
export interface SearchSourceRegistry {
  register(source: SearchSource): void;
}

/** One message hit of `messageMatches`: ranges are `[start, end)` in `snippet`. */
export interface MessageMatch {
  messageId: string;
  snippet: string;
  ranges: [number, number][];
}

/** `search.inConversation` (L25 §3.1). */
export interface MessagePageInput {
  conversationId: string;
  q: string;
  cursor?: string | undefined;
  limit?: number | undefined;
}
export interface MessagePage {
  items: DatedMatch[];
  nextCursor: string | null;
}

export type SearchQueryInput = z.output<typeof SearchQueryInputSchema>;

/** Runs a read of the index away from the Core thread. It sees every committed write. */
export type IndexReader = <I, O>(
  definition: ReadDefinition<I, O>,
  input: I,
  signal?: AbortSignal,
) => Promise<O>;

/** The search part of the `search.*` handlers' facade. */
export interface SearchService extends SearchSourceRegistry {
  /**
   * Catches the index up with the change feed (rebuilding it when the feed no longer holds its
   * cursor, or when the registered kinds changed) and follows the feed from then on. Call once,
   * after every source is registered.
   */
  start(): void;
  /** An abort ends the statement in the reader thread too. */
  query(input: SearchQueryInput, principal: Principal, signal?: AbortSignal): Promise<SearchResult>;
  /**
   * Messages of one conversation whose body matches `q` (every token as a prefix, L25 §5.1 rule
   * 4), at most `limit`, each with its snippet and highlight ranges: `messages.search` (L06 §3.1).
   */
  messageMatches(conversationId: string, q: string, limit: number): Promise<MessageMatch[]>;
  /** The same matches with their time, newest first (`search.inConversation`, L25 §3.1). */
  inConversation(input: MessagePageInput, principal: Principal): Promise<MessagePage>;
  /** `search.rebuild`: every document re-read from its source, the FTS tables rebuilt. */
  rebuild(): CommandResult<{ ok: true }>;
  /** Resolves when the index has everything. A rebuild takes many short writes (R5505). */
  rebuilt(): Promise<void>;
  /** Stops following the feed. */
  stop(): void;
}
