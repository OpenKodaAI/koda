import { APP_VERSION_KEY, clearRuntimeInstalls } from '../db';
import { existsSync, rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { ImportReport } from '@koda/contracts/entities/storage';
import { parseEventPayload, type EventName } from '@koda/contracts/events';
import { KodaError, toIso, type Clock, type IdGenerator } from '../kernel';
import { EXPORT_REMOVED_META_KEYS } from './export';
import { clearImported } from './import-clear';
import { sealHosts } from './seal-hosts';
import { sealTriggers } from './seal-triggers';
import { sealLiveWork } from './seal-work';
import type { StorageLayout } from './layout';
import type {
  FaultPoint,
  ImportSanitizer,
  PrepareSeal,
  PreparedSeal,
  RestoredGrant,
} from './ports';
import { writeMarker } from './replace';

/**
 * The `sanitizing` (import) and `sealing` steps of a database replacement (L02 §4.4, §5.10), in
 * one transaction of `koda.db.next`. The staged database may be at any head this binary knows
 * (a backup from before `kernel_m1` has no `jobs`): every statement is guarded by the existence
 * of its table, and migrations run at the next boot.
 */

export type SealDevices = (
  next: Database.Database,
  deps: { now: number; eventId(): string },
) => { revoked: number };

export interface SealOptions {
  source: 'restore' | 'import';
  /** The replaced database's `instance.id` (L02 §4.4 step 8). */
  instanceId: string;
  sanitizers: readonly ImportSanitizer[];
  /** Rows the earlier steps report (workspace files an import skipped). */
  reported?: ImportReport['disabled'];
  /** Same-machine restore: signs the covered rows after every other step (L03 AC 39). */
  sign?: ((conn: Database.Database) => void) | undefined;
  /** Restore: what the person allowed in the same-machine branch. */
  confirmed?: readonly RestoredGrant[] | undefined;
  /** Restore: revokes the devices that the replaced database does not vouch for. */
  sealDevices?: SealDevices | undefined;
  /** "Go back": the database keeps the version that wrote it, for the update after it. */
  goBack?: boolean | undefined;
}

/** `ImportReportSchema.disabled` holds at most this many rows; the event carries the full count. */
const REPORT_MAX_ITEMS = 10_000;
/** `ImportReportSchema.endpoints` holds at most this many rows. */
const REPORT_MAX_ENDPOINTS = 1_000;

export function hasTable(conn: Database.Database, name: string): boolean {
  return (
    conn.prepare("select 1 from sqlite_schema where type = 'table' and name = ?").get(name) !==
    undefined
  );
}

function insertEvent(
  conn: Database.Database,
  deps: { clock: Clock; ids: IdGenerator },
  name: EventName,
  payload: unknown,
): void {
  const parsed = parseEventPayload(name, payload);
  if (!parsed.success) throw new KodaError('core.internal', { detail: `invalid ${name}` });
  conn
    .prepare(
      `insert into events (id, name, at, principal, audit, payload) values (?, ?, ?, 'local-desktop', 1, ?)`,
    )
    .run(deps.ids.next('evt'), name, deps.clock.now(), JSON.stringify(parsed.data));
}

/**
 * The `sanitizing` (import) and `sealing` steps (L02 §4.4, §5.10) in one transaction of
 * `koda.db.next`. Steps 1, 2 and 5 (runs, approvals, agent inputs, processes) are
 * `seal-work.ts` (M3), step 4 (what starts automations) is `seal-triggers.ts` (M7). The covered-row
 * sanitizer owns step 6, the owner of the devices step 7.
 */
export function sealNext(
  layout: StorageLayout,
  deps: { clock: Clock; ids: IdGenerator },
  options: SealOptions,
): ImportReport {
  const conn = new Database(layout.next, { fileMustExist: true });
  const sanitizers = options.sanitizers.filter(
    ({ importOnly }) => !importOnly || options.source === 'import',
  );
  try {
    conn.pragma('trusted_schema = OFF');
    conn.pragma('foreign_keys = ON');
    conn.pragma('journal_mode = DELETE');
    const now = deps.clock.now();
    const has = (table: string) => hasTable(conn, table);
    const report = conn.transaction((): ImportReport => {
      const meta = conn.prepare(
        `insert into kernel_meta (key, value, updated_at) values (?, ?, ?)
         on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
      );
      // An archive's metadata must be gone before the owners write replacements. Otherwise the
      // cleanup would delete the fresh anchor while leaving its seal marker in place (L02 §4.4).
      const remove = conn.prepare('delete from kernel_meta where key = ?');
      remove.run('guardrail.legacySealDone');
      const discarded =
        options.source === 'import' ? EXPORT_REMOVED_META_KEYS : ['guardrail.anchor'];
      for (const key of discarded) remove.run(key);
      // Step 8 first: the covered-row sanitizer seals against this machine and the new epoch.
      // On a pre-M3 schema, the missing marker lets the boot seal run after migrations (R104).
      meta.run('instance.id', JSON.stringify(options.instanceId), now);
      meta.run('data.epoch', JSON.stringify(deps.ids.ulid()), now);
      // What this version reads in is not from before an update of this installation (L02 §5.8).
      if (!options.goBack) meta.run(APP_VERSION_KEY, 'null', now);
      clearRuntimeInstalls(conn);
      const found = [
        ...(options.reported ?? []),
        ...sanitizers.flatMap((s) => [...s.sanitize(conn)]),
      ];
      if (options.source === 'import') found.push(...clearImported(conn, has));
      // Record each cancellation with the permission resets in the same report.
      sealLiveWork(conn, has, now, (kind, id) => {
        found.push({
          kind,
          id: (id || '-').slice(0, 256),
          labelKey: 'storage.import.work_cancelled',
        });
      });
      found.push(...sealTriggers(conn, has, { source: options.source, now }));
      if (options.source === 'import') found.push(...sealHosts(conn, has, () => deps.ids.ulid()));
      const { revoked = 0 } =
        options.sealDevices?.(conn, { now, eventId: () => deps.ids.next('evt') }) ?? {};
      const disabled = found.slice(0, REPORT_MAX_ITEMS);
      const report: ImportReport = {
        source: options.source,
        importedAt: toIso(now),
        disabled,
        endpoints: sanitizers
          .flatMap((s) => [...(s.endpoints?.(conn) ?? [])])
          .slice(0, REPORT_MAX_ENDPOINTS),
        devicesRevoked: revoked,
      };
      meta.run('import.lastReport', JSON.stringify(report), now);
      // Step 3: jobs that belong to the source machine's process (an import kept none).
      if (has('jobs')) {
        conn.prepare("delete from jobs where portable = 0 or status = 'leased'").run();
      }
      // Step 8: machine-local keys.
      conn
        .prepare(
          "delete from kernel_meta where key like 'boot.%' or key in ('backup.lastAt', 'recount.lastAt')",
        )
        .run();
      if (options.source === 'import') {
        insertEvent(conn, deps, 'storage.imported', { disabledCount: found.length });
      } else {
        insertEvent(conn, deps, 'storage.restored', {
          resetCount: found.length,
          devicesRevoked: report.devicesRevoked,
        });
      }
      options.sign?.(conn);
      return report;
    })();
    return report;
  } finally {
    conn.close();
  }
}

/** The reservation spans the sealed copy, external anchor and marker, never a SQLite await. */
export async function sealReplacement(
  layout: StorageLayout,
  deps: { clock: Clock; ids: IdGenerator; prepareSeal?: PrepareSeal; fault?: FaultPoint },
  options: SealOptions,
): Promise<void> {
  let seal: PreparedSeal | undefined;
  try {
    seal = await deps.prepareSeal?.(options.instanceId, options.confirmed);
    sealNext(layout, deps, {
      ...options,
      // What was signed is checked before any step may change it, and signed again after all.
      sanitizers: seal
        ? seal.sign
          ? [seal, ...options.sanitizers]
          : [...options.sanitizers, seal]
        : options.sanitizers,
      sign: seal?.sign?.bind(seal),
    });
    await seal?.stageAnchor();
    await deps.fault?.('replace.afterSealing');
    writeMarker(layout, { op: 'swap' });
  } finally {
    // A directory fsync can throw after the marker's rename. Never discard a committed copy.
    const committed = existsSync(layout.replaceMarker);
    seal?.finish(committed);
    if (!committed) rmSync(layout.next, { force: true });
  }
}
