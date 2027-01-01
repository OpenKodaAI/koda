import { CONTRACT_VERSION } from '@koda/contracts/version';
import type { Db } from '../../db';
import type { Clock } from '../../kernel';
import type { CoreSession, HostHello, NewDataDirectory } from './ports';
import type { SyncRows } from './sync-row';

const HOUR_MS = 3_600_000;

export interface GreetingDeps {
  db: Db;
  clock: Clock;
  sync: SyncRows;
  desktopVersion: string;
  settings(): { maxOfflineHours: number; idleExitHours: number; closedSessionDays: number };
}

/**
 * `hostlink.hello`, and what its answer changes here before anything else is sent (L24b §5.28
 * step 1). A Core that was installed again, or whose database is an older copy, knows nothing of
 * the places that this desktop remembers.
 */
export async function greet(
  deps: GreetingDeps,
  { call, hostId }: Pick<CoreSession, 'call' | 'hostId'>,
  renewed: readonly NewDataDirectory[],
): Promise<HostHello> {
  const { db, sync } = deps;
  const { maxOfflineHours, idleExitHours, closedSessionDays } = deps.settings();
  const hello = await call.hostlink.hello({
    contractVersion: CONTRACT_VERSION,
    desktopVersion: deps.desktopVersion,
    maxOfflineMs: maxOfflineHours * HOUR_MS,
    idleExitMs: idleExitHours * HOUR_MS,
    closedSessionRetentionMs: closedSessionDays * 24 * HOUR_MS,
  });
  const known = sync.get(hostId);
  const other =
    known.remote_data_dir_id !== hello.dataDirId || hello.changeSeqHead < known.remote_change_seq;
  db.write((tx) => {
    if (other) {
      for (const listener of renewed) listener(tx, hostId);
      sync.reset(tx, hostId, hello.dataDirId);
    }
    sync.set(tx, hostId, { last_sync_at: deps.clock.now() });
  });
  return hello;
}
