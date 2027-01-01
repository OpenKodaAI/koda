import { SETTING_KEYS } from '@koda/contracts/settings';
import type { SettingsCoveredWrites } from './ports';
import type { Principal } from '@koda/contracts/principal';
import type { Clock } from '../kernel';
import type { Db, WriteTx } from '../db';

/**
 * Rows of `settings` (workspace scope, L26 §2.1) and `device_settings` (per principal, §2.2).
 * Values are JSON; the registry schemas are applied by the callers. A row that is not valid JSON
 * reads as absent (the key then reads as its default).
 */
export interface SettingsStore {
  workspace(key: string): unknown;
  workspaceAll(): Map<string, unknown>;
  device(owner: string, key: string): unknown;
  deviceAll(owner: string): Map<string, unknown>;
  putWorkspace(tx: WriteTx, key: string, value: unknown, principal: Principal): void;
  deleteWorkspace(tx: WriteTx, key: string): void;
  putDevice(tx: WriteTx, owner: string, key: string, value: unknown): void;
  deleteDevice(tx: WriteTx, owner: string, key: string): void;
}

/** `undefined` = no row (or an unreadable one). */
function parse(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function toMap(rows: { key: string; value: string }[]): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const row of rows) {
    const value = parse(row.value);
    if (value !== undefined) map.set(row.key, value);
  }
  return map;
}

export function createSettingsStore({
  db,
  clock,
  covered,
}: {
  db: Db;
  clock: Clock;
  covered?: SettingsCoveredWrites;
}): SettingsStore {
  const c = db.conn;
  const wsGet = c.prepare('select value from settings where key = ?').pluck();
  const wsAll = c.prepare('select key, value from settings');
  const wsPut = c.prepare(
    `insert into settings (key, value, updated_at, updated_by) values (?, ?, ?, ?)
     on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at,
     updated_by = excluded.updated_by`,
  );
  const wsDel = c.prepare('delete from settings where key = ?');
  const devGet = c
    .prepare('select value from device_settings where principal = ? and key = ?')
    .pluck();
  const devAll = c.prepare('select key, value from device_settings where principal = ?');
  const devPut = c.prepare(
    `insert into device_settings (principal, key, value, updated_at) values (?, ?, ?, ?)
     on conflict (principal, key) do update set value = excluded.value,
     updated_at = excluded.updated_at`,
  );
  const devDel = c.prepare('delete from device_settings where principal = ? and key = ?');

  return {
    workspace: (key) =>
      covered?.covers(key) ? covered.read(key) : parse(wsGet.get(key) as string | undefined),
    workspaceAll() {
      const rows = toMap(wsAll.all() as { key: string; value: string }[]);
      // A narrowing may exist only in the overlay or in verified memory after a deletion.
      if (covered)
        for (const key of SETTING_KEYS) {
          if (covered.covers(key)) rows.set(key, covered.read(key));
        }
      return rows;
    },
    device: (owner, key) => parse(devGet.get(owner, key) as string | undefined),
    deviceAll: (owner) => toMap(devAll.all(owner) as { key: string; value: string }[]),
    putWorkspace(_tx, key, value, principal) {
      wsPut.run(key, JSON.stringify(value), clock.now(), principal);
    },
    deleteWorkspace(_tx, key) {
      wsDel.run(key);
    },
    putDevice(_tx, owner, key, value) {
      devPut.run(owner, key, JSON.stringify(value), clock.now());
    },
    deleteDevice(_tx, owner, key) {
      devDel.run(owner, key);
    },
  };
}

/**
 * Whose device rows a principal reads and writes (§2.2): a paired device its own; the local
 * desktop, and main's bridge client or the Core itself acting for it (`system`, L30 §5.10.1),
 * `local-desktop`'s; any other principal has its own (always empty) set.
 */
export function deviceOwner(principal: Principal): string {
  return principal === 'system' ? 'local-desktop' : principal;
}

/** Stable JSON for equality (object keys sorted), used for "equal to the default". */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}
