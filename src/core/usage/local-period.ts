import type { Db } from '../db';
import { localBucket } from './buckets';
import { createProjectionStateStore } from './lifecycle/state';

const DAY = 86_400_000;
const MINUTE = 60_000;
const KEPT = 16;

export interface Instants {
  /** UTC ms: `from` is a part of the period and `to` is not. */
  from: number;
  to: number;
}

/** First minute whose local date has reached `date` (`YYYY-MM-DD`). */
function reached(date: string, zone: string): number {
  const wall = Date.parse(`${date}T00:00:00Z`);
  let lo = wall - DAY;
  let hi = wall + DAY;
  while (hi - lo > MINUTE) {
    const mid = lo + Math.floor((hi - lo) / (2 * MINUTE)) * MINUTE;
    if (localBucket(mid, zone).bucket.slice(0, 10) < date) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** The instants of a local day (`YYYY-MM-DD`) or month (`YYYY-MM`). */
export function instantsOf(period: string, zone: string): Instants {
  const month = period.length === 7;
  const next = new Date(`${month ? `${period}-01` : period}T00:00:00Z`);
  if (month) next.setUTCMonth(next.getUTCMonth() + 1);
  else next.setUTCDate(next.getUTCDate() + 1);
  return {
    from: reached(month ? `${period}-01` : period, zone),
    to: reached(next.toISOString().slice(0, 10), zone),
  };
}

/**
 * Where a local period has to be read (L21 §5.6, R4665). While the stored buckets are in another
 * zone, or in more than one, they say too little about today: the newest rows move last. Then the
 * ledger rows are read by their time. Undefined: the projection is right for `zone`.
 */
export function createPeriodGuard(db: Pick<Db, 'conn'>) {
  const state = createProjectionStateStore(db);
  const known = new Map<string, Instants>();
  return (period: string, zone: string | undefined): Instants | undefined => {
    const now = state.read();
    // Without a state no zone was ever compared, and a reader that names no zone cannot be wrong.
    const used = zone ?? now?.target ?? undefined;
    if (used === undefined || (now?.target === null && now.zone === used)) return undefined;
    const key = `${period} ${used}`;
    let found = known.get(key);
    if (!found) {
      if (known.size >= KEPT) known.clear();
      found = instantsOf(period, used);
      known.set(key, found);
    }
    return found;
  };
}
