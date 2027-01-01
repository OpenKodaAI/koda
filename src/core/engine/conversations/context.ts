import type { RunView } from '@koda/contracts/entities/session';
import type { Principal } from '@koda/contracts/principal';
import { parseEventPayload } from '@koda/contracts/events';
import type { Clock, IdGenerator } from '../../kernel';
import { KodaError } from '../../kernel';
import type { ChangeFeed, Db, EventStore, WriteTx } from '../../db';
import type { AgentDirectory, EngineEvents, Jobs, ModelCheck } from '../ports';
import { CONVERSATION_COLUMNS, type ConversationRow } from './rows';

/** What the conversation services share: injected ports plus the row reads. */
export interface ConversationsDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  directory: AgentDirectory;
  jobs: Jobs;
  bus: EngineEvents;
  /** L04's availability check of a chosen model; absent = not checked (before M2's wiring). */
  models?: ModelCheck;
  /** Synchronous membership check against a ready checkout in the creating transaction. */
  requireWorktree?(id: string): { hostId: string | null };
  /** Fails with `host.not_found` for a host that takes no new session. */
  requireHost?(id: string): void;
}

/** The run side (package S), attached after both halves of the engine are built. */
export interface ConversationRuns {
  maintaining(conversationId: string): boolean;
  purge?(tx: WriteTx, conversationId: string): void;
  /** Non-terminal runs of the conversation, queue order (`conversations.get`). */
  nonTerminal(conversationId: string): RunView[];
  /** Stops every non-terminal run of the conversation (`force` of finish / archive). */
  stopAll(conversationId: string, principal: Principal): void;
}

export interface ConversationsContext extends ConversationsDeps {
  /** Set by `attachRuns`; absent before M3's wiring (no runs exist then). */
  runs: { port?: ConversationRuns };
  /** The live (not tombstoned) row, or undefined. */
  find(id: string): ConversationRow | undefined;
  /** The live row, or `conversation.not_found`. */
  require(id: string): ConversationRow;
  /** Runs `fn` in `tx`, or in a new write transaction when there is none. */
  inTx<T>(tx: WriteTx | undefined, fn: (tx: WriteTx) => T): T;
  /** Appends the `conversations` feed row of `id`; returns its seq. */
  touch(tx: WriteTx, id: string, op?: 'upsert' | 'delete'): number;
  /** A persisted domain event about the conversation (L06 §3.4), validated against L18's catalogue. */
  record(
    tx: WriteTx,
    name: 'conversation.created' | 'conversation.archived' | 'conversation.deleted',
    row: Pick<ConversationRow, 'id' | 'kind'>,
    principal: Principal,
  ): void;
}

export function createContext(deps: ConversationsDeps): ConversationsContext {
  const findStmt = deps.db.conn.prepare(
    `select ${CONVERSATION_COLUMNS} from conversations where id = ? and deleted_at is null`,
  );
  const find = (id: string) => findStmt.get(id) as ConversationRow | undefined;
  return {
    ...deps,
    runs: {},
    find,
    require(id) {
      const row = find(id);
      if (!row) throw new KodaError('conversation.not_found', { params: { id } });
      return row;
    },
    inTx(tx, fn) {
      return tx ? fn(tx) : deps.db.write(fn);
    },
    touch(tx, id, op = 'upsert') {
      return deps.feed.append(tx, [{ topic: 'conversations', entityId: id, op }]);
    },
    record(tx, name, row, principal) {
      const payload = parseEventPayload(name, { conversationId: row.id, kind: row.kind });
      if (!payload.success) {
        throw new KodaError('core.internal', { detail: `invalid ${name} payload` });
      }
      deps.events.append(tx, {
        name,
        principal,
        payload: payload.data,
        entityKind: 'conversation',
        entityId: row.id,
      });
    },
  };
}
