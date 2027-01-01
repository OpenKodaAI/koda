import type { MessageEntity } from '@koda/contracts/entities/message';
import type { PreparedHistory, OwnerCheck } from './history-data';
import type { WriteTx } from '../db';
import type { HistoryIndex, HistoryFile } from './history-index';
export type { HistoryIndex, HistoryFile } from './history-index';

export interface HistoryImport {
  agentId: string;
  conversation: {
    id: string;
    title: string;
    parentConversationId?: string | undefined;
    forkedFromMessageId?: string | undefined;
  };
  sessions: readonly { id: string; parentSessionId?: string | undefined }[];
  messages: readonly (MessageEntity & { sessionId: string; ord?: number | undefined })[];
  /** Reuse this map across a batch when one archived conversation refers to another. */
  ids: ReadonlyMap<string, string>;
  copiedBlobs: ReadonlySet<string>;
}
export interface HistoryImporter {
  importHistory(tx: WriteTx, input: HistoryImport): { conversationId: string };
}

/**
 * The history of one agent, written in several transactions (R5503). Its conversations have a time
 * of deletion and no agent until `publish`, so nothing shows or finds them.
 */
export interface StagedHistory {
  /** Writes until `over` says so; false when nothing is left. */
  write(tx: WriteTx, over: () => boolean): boolean;
  /** Shows all conversations, in the transaction that creates the agent. */
  publish(tx: WriteTx): void;
  /** Removes what this import wrote, after an error. */
  discard(): void;
}

export interface HistoryTransfer extends HistoryImporter {
  prepareHistory(raw: unknown, owns?: OwnerCheck): PreparedHistory;
  index(): HistoryIndex;
  importStaged(
    agentId: string,
    index: HistoryIndex,
    files: HistoryFile,
    copiedBlobs: ReadonlySet<string>,
  ): StagedHistory;
  /** At the start: removes what an earlier import never published. Returns how many conversations. */
  discardUnpublished(): number;
  importBatch(
    tx: WriteTx,
    agentId: string,
    histories: readonly PreparedHistory[],
    copiedBlobs: ReadonlySet<string>,
  ): void;
}
export type { PreparedHistory } from './history-data';
