import type { UsageChip } from '@koda/contracts/entities/status';
import { toIso } from '../kernel';
import type { ProvidersContext } from './context';
import type { WindowRow } from './store';
import { CREDITS } from './usage-windows';
import { isStale } from './views';

/** The limits that the status bar shows (L22 §5.5), from what L04 stored. */

const MAX_CHIPS = 32;
const MAX_WINDOWS = 8;
const RANK: Record<UsageChip['state'], number> = { reported: 0, stale: 1, unknown: 2 };

/** The tightest window decides the tone of a chip, so it is never the one left out. */
function kept(rows: readonly WindowRow[]): readonly WindowRow[] {
  if (rows.length <= MAX_WINDOWS) return rows;
  return rows.toSorted((a, b) => (b.used ?? -1) - (a.used ?? -1)).slice(0, MAX_WINDOWS);
}

function windowsOf(rows: readonly WindowRow[], now: number): Pick<UsageChip, 'state' | 'windows'> {
  const known = rows.filter((row) => row.used !== null);
  if (known.length === 0) return { state: 'unknown', windows: [] };
  return {
    state: known.some((row) => !isStale(row, now)) ? 'reported' : 'stale',
    windows: kept(rows).map((row) => ({
      id: row.window_key,
      label: row.label,
      used: row.used,
      resetsAt: row.resets_at === null ? null : toIso(row.resets_at),
      observedAt: row.observed_at === null ? null : toIso(row.observed_at),
    })),
  };
}

export function createUsageChips({ store }: Pick<ProvidersContext, 'store'>) {
  return {
    /** One chip for each connection with a subscription login or an OpenRouter limit. */
    chips(now: number): UsageChip[] {
      const windows = store.allWindows();
      const credentials = store.allCredentials();
      return store
        .connections()
        .flatMap((connection): UsageChip[] => {
          const own = credentials.filter((row) => row.connection_id === connection.id);
          const main = own.find((row) => row.id === connection.default_credential_id);
          const rows = windows.filter((row) => row.credential_id === main?.id);
          const reports =
            own.some((row) => row.kind === 'cli') || rows.some((row) => row.window_key === CREDITS);
          if (!reports) return [];
          const plan = main?.kind === 'cli' ? main.plan_name : null;
          return [
            {
              providerId: connection.id,
              brand: connection.brand,
              name: connection.name,
              ...(plan === null ? {} : { plan }),
              ...windowsOf(rows, now),
            },
          ];
        })
        .sort((a, b) => RANK[a.state] - RANK[b.state])
        .slice(0, MAX_CHIPS);
    },
  };
}
