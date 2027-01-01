import { deletedRead, exportRead } from './reads/export.ts';
import { reportRead, seenRead, seriesRead } from './reads/report.ts';
import { costRead, sessionLedgerRead, sessionsRead } from './reads/sessions.ts';

/** Every read of the ledger that runs in a reader thread (L21 §5.9, L02 §5.3). */
export const USAGE_READS = [
  reportRead,
  seriesRead,
  seenRead,
  sessionsRead,
  sessionLedgerRead,
  costRead,
  exportRead,
  deletedRead,
];
