import type { InstallsDeps } from './ports';
import type { InstallRow, InstallRows, Waiting } from './rows';

/** An order that a host did not take for this long is said to the person, once (L24b §4.8 note 1). */

const DAY = 24 * 3_600_000;

function whatOf(row: InstallRow, observed: 'active' | 'paused' | undefined): Waiting {
  if (row.desired === 'removed') return 'uninstall';
  if (row.rev_installed === null) return 'install';
  if (row.desired === 'paused' && observed !== 'paused') return 'pause';
  return row.desired === 'installed' && observed === 'paused' ? 'resume' : 'update';
}

export function tellWaiting(deps: Pick<InstallsDeps, 'db' | 'clock'>, rows: InstallRows): void {
  const now = deps.clock.now();
  const late = rows
    .waiting()
    .filter(
      ({ owed_at: owedAt, told_at: toldAt }) => toldAt === null && now - (owedAt ?? now) >= DAY,
    );
  if (late.length === 0) return;
  deps.db.write((tx) => {
    for (const row of late) {
      rows.patch(tx, row.install_id, { told_at: now });
      rows.tell(tx, row, { waiting: whatOf(row, rows.observedOf(row)?.state) });
    }
  });
}
