import type { DriverPoint } from '@koda/contracts/computer-driver';
import type { Clock } from '../../kernel';
import { movedBy } from '../frames/scale';
import { ANSWER_WINDOW_MS, MOVED_POINTS, type PersonWatch } from '../session/person';

/** What `koda-desk` saw, on the clock of this Core that nobody sets (R5204). */
export interface DeskActivity {
  cursor: DriverPoint | null;
  lastInjectedAt: number | null;
  /** The last input of anybody else. Null: none since it started. */
  personAt: number | null;
}

/**
 * Finds what the person of a host did with the mouse and the keyboard (L23 §5.7). `koda-desk` sees
 * both its own events and the last input of the system, with one clock and with no way between
 * them, so it decides and this only asks (R5058).
 */
export function createDeskWatch(deps: {
  clock: Pick<Clock, 'monotonic'>;
  activity(): Promise<DeskActivity>;
  scale(): number;
  onPerson(): void;
}): PersonWatch {
  let baseline: DriverPoint | null = null;
  /** Every input until here is known. */
  let known = deps.clock.monotonic() + ANSWER_WINDOW_MS;
  let found = false;

  async function look(pointer: boolean): Promise<boolean> {
    if (found) return true;
    const { cursor, personAt } = await deps.activity();
    const moved =
      pointer &&
      cursor !== null &&
      baseline !== null &&
      movedBy(baseline, cursor, deps.scale(), 'linux') > MOVED_POINTS;
    if (!moved && (personAt === null || personAt <= known)) return false;
    if (!found) deps.onPerson();
    found = true;
    return true;
  }

  return {
    async reset() {
      found = false;
      known = deps.clock.monotonic() + ANSWER_WINDOW_MS;
      baseline = (await deps.activity()).cursor;
    },
    async acted(target) {
      baseline = target ?? (await deps.activity()).cursor ?? baseline;
    },
    touched: (pointer) => look(pointer),
    interrupted: () => look(true),
    stop: () => undefined,
  };
}
