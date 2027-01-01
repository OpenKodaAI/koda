import type { CoreSession } from '../link/ports';
import type { InstallRow } from './rows';

/** How often an install gets another name on one link (L24b §4.8, R5435). */
const MOST = 3;

type Named = Pick<InstallRow, 'install_id' | 'automation_id' | 'generation'>;
const keyOf = (row: Named) => `${row.install_id}:${row.generation}`;

/**
 * A host can say of every name that it is used up, or older than what it has. Each automation gets
 * three others on a link. After that it waits for the next link, or for another wish of the person.
 */
export function createRenewals() {
  const links = new WeakMap<CoreSession, Map<string, { count: number; held?: string }>>();
  const of = (session: CoreSession) => {
    const known = links.get(session) ?? new Map<string, { count: number; held?: string }>();
    links.set(session, known);
    return known;
  };
  return {
    isHeld: (session: CoreSession, row: Named): boolean =>
      of(session).get(row.automation_id)?.held === keyOf(row),
    /** Counts one more. False: it waits. */
    take(session: CoreSession, row: Named): boolean {
      const key = keyOf(row);
      const before = of(session).get(row.automation_id);
      if (before?.held === key) return false;
      // Held under another generation: something else is wanted of it since.
      const count = before && before.held === undefined ? before.count : 0;
      const mayGo = count < MOST;
      of(session).set(row.automation_id, mayGo ? { count: count + 1 } : { count, held: key });
      return mayGo;
    },
  };
}
export type Renewals = ReturnType<typeof createRenewals>;
