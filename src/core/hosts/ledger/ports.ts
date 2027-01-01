import type { Db, WriteTx } from '../../db';
import type { Clock, Logger } from '../../kernel';
import type { SyncRows } from '../link/sync-row';

/** What the copy of the ledger of a host needs (L21 §5.12). */
export interface LedgerDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  sync: SyncRows;
  /** Checks every row and stores what is good. `unknown`: rows whose run is not here yet. */
  mirrorUsage(
    tx: WriteTx,
    hostId: string,
    rows: readonly unknown[],
    options: { last: boolean; quiet: true },
  ): { unknown: number; refused: number };
}

/** An event of a log as the host sent it, before any check of its content. */
export interface SessionEventInput {
  type: string;
  payload: unknown;
}
