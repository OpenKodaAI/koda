import type { OutputOf } from '@/services';
import { pagedCsv } from '../lib/paged-csv';

export type SecurityPage = OutputOf<'audit.list'>;
export type SecurityRow = SecurityPage['items'][number];

/** The names stay the same in every language, as those of the decision file do. */
const COLUMNS: Record<string, (row: SecurityRow) => string> = {
  id: ({ id }) => id,
  time: ({ at }) => at,
  event: ({ name }) => name,
  principal: ({ principal }) => principal,
  entity_kind: ({ entityKind }) => entityKind ?? '',
  entity_id: ({ entityId }) => entityId ?? '',
  origin: ({ origin }) => origin ?? '',
  details: ({ payload }) => JSON.stringify(payload),
};

/** The whole security log, the newest first. A row holds names and ids, never a secret value. */
export const securityCsv = (read: (cursor: string | undefined) => Promise<SecurityPage>) =>
  pagedCsv(COLUMNS, read);
