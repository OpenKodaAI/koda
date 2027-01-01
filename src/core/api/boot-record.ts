import { toIso, type Clock, type CoreConfig, type IdGenerator } from '../kernel';
import { APP_VERSION_KEY, type Db, type EventStore, type KernelMeta } from '../db';

export interface BootRecord {
  instanceId: string;
  dataEpoch: string;
  bootId: string;
  previousShutdown: 'clean' | 'running' | 'none';
  previousBootStable: boolean;
  /** The version that opened this database last, when it was another one. */
  previousVersion?: string;
}

export interface RecordBootDeps {
  db: Db;
  meta: KernelMeta;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  config: CoreConfig;
  appVersion: string;
  schemaHead: string | null;
  opened: { startedAt: number };
}

/**
 * L01 §5.2 step 6 and the boot's own facts, in one transaction: mints `instance.id` and
 * `data.epoch` on a new data directory (L02 mints a new epoch on restore and import), reads the
 * previous `boot.lastShutdown` and `boot.stable`, then sets `boot.lastShutdown = running`,
 * `boot.stable = false` and increments `boot.count` (the boot id). Records `core.started`, and
 * `core.recovered_from_crash` (with `boot.lastCrashAt` = when the crash was detected) and
 * `core.safe_mode_entered` (audit) when they apply (L01 §3.5).
 *
 * `previousBootStable` is true when the previous boot reached step 12 or shut down cleanly, and
 * on a new data directory (there was no previous boot to distrust).
 */
export function recordBoot(deps: RecordBootDeps): BootRecord {
  const { db, meta, events, clock, ids, config } = deps;
  const last = meta.get('boot.lastShutdown');
  const previousShutdown = last === 'clean' || last === 'running' ? last : 'none';
  const previousBootStable = previousShutdown !== 'running' || meta.get('boot.stable') === true;
  const lastVersion = meta.get(APP_VERSION_KEY);
  const previousVersion =
    typeof lastVersion === 'string' && lastVersion !== deps.appVersion ? lastVersion : undefined;
  return db.write((tx) => {
    meta.set(tx, APP_VERSION_KEY, deps.appVersion);
    const existingId = meta.get('instance.id');
    const instanceId = typeof existingId === 'string' ? existingId : ids.ulid();
    const existingEpoch = meta.get('data.epoch');
    const dataEpoch = typeof existingEpoch === 'string' ? existingEpoch : ids.ulid();
    const bootCount = Number(meta.get('boot.count') ?? 0) + 1;
    meta.set(tx, 'instance.id', instanceId);
    meta.set(tx, 'data.epoch', dataEpoch);
    meta.set(tx, 'boot.lastShutdown', 'running');
    meta.set(tx, 'boot.stable', false);
    meta.set(tx, 'boot.count', bootCount);
    if (deps.schemaHead) meta.set(tx, 'schema.head', deps.schemaHead);
    const now = clock.now();
    if (previousShutdown === 'running') {
      meta.set(tx, 'boot.lastCrashAt', toIso(now));
      events.append(tx, {
        name: 'core.recovered_from_crash',
        principal: 'system',
        payload: { lastCrashAt: toIso(now), previousBootStable },
      });
    }
    if (config.safeMode) {
      events.append(tx, {
        name: 'core.safe_mode_entered',
        principal: 'system',
        audit: true,
        payload: { reason: config.safeModeReason ?? 'user' },
      });
    }
    events.append(tx, {
      name: 'core.started',
      principal: 'system',
      payload: {
        coreVersion: deps.appVersion,
        bootMs: Math.max(0, now - deps.opened.startedAt),
        safeMode: config.safeMode,
        previousShutdown,
      },
    });
    return {
      instanceId,
      dataEpoch,
      bootId: String(bootCount),
      previousShutdown,
      previousBootStable,
      ...(previousVersion ? { previousVersion } : {}),
    };
  });
}
