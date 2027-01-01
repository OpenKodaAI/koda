import type Database from 'better-sqlite3';
import * as z from 'zod';
import { DeviceScopeSchema } from '@koda/contracts/entities/remote';
import type { RestoreSeal } from './ports';

/** A restore must not bring back a device that the user removed (L24 §5.13, L02 §4.4 step 7). */

const hasDevices = (conn: Database.Database): boolean =>
  conn
    .prepare("select 1 from sqlite_schema where type = 'table' and name = 'remote_devices'")
    .get() !== undefined;

/**
 * Who a device is. A file of a backup can say anything about an id, and the key is what opens the
 * door, so all three have to be the same in both databases (R4792).
 */
interface Identity {
  id: string;
  publicKey: Buffer;
  origin: string;
}
const identities = (conn: Database.Database) =>
  conn
    .prepare<[], Identity>(
      `select id, public_key as publicKey, origin from remote_devices where state <> 'revoked'`,
    )
    .all();

/** The devices that stay as they are, or null when nobody can say: then none does. */
function kept(current: Database.Database | null): ReadonlyMap<string, Identity> | null {
  if (!current) return null;
  try {
    if (!hasDevices(current)) return new Map();
    return new Map(identities(current).map((one) => [one.id, one]));
  } catch {
    return null;
  }
}

function toRevoke(current: Database.Database | null, next: Database.Database): string[] {
  if (!hasDevices(next)) return [];
  const known = kept(current);
  return identities(next).flatMap(({ id, publicKey, origin }) => {
    const now = known?.get(id);
    return now?.origin === origin && now.publicKey.equals(publicKey) ? [] : [id];
  });
}

interface Trust {
  id: string;
  scopes: string;
  expiresAt: number;
  confirms: number;
  notifications: number;
  credential: Buffer | null;
  signs: number;
}
const TRUST = `select id, scopes, expires_at as expiresAt, confirm_on_device as confirms,
  notifications, webauthn_cred_id as credential, webauthn_sign_count as signs from remote_devices`;
const ScopesSchema = z.array(DeviceScopeSchema);
const scopesOf = (text: string) => {
  const found = ScopesSchema.safeParse(JSON.parse(text));
  return found.success ? found.data : [];
};

/**
 * What was taken from a device after the backup stays taken: a scope, a credential, the right to
 * confirm its own calls, days until it expires, its notifications. What it was given since is not in the backup.
 */
function narrow(current: Database.Database, next: Database.Database): void {
  const now = new Map(
    current
      .prepare<[], Trust>(`${TRUST} where state <> 'revoked'`)
      .all()
      .map((row) => [row.id, row]),
  );
  const write = next.prepare(
    `update remote_devices set scopes = ?, expires_at = ?, confirm_on_device = ?, notifications = ?,
       webauthn_sign_count = ? where id = ?`,
  );
  const forget = next.prepare(
    `update remote_devices set confirm_on_device = 0, webauthn_cred_id = null,
       webauthn_public_key = null, webauthn_sign_count = 0 where id = ?`,
  );
  for (const row of next.prepare<[], Trust>(`${TRUST} where state <> 'revoked'`).all()) {
    const known = now.get(row.id);
    if (!known) continue;
    const allowed = new Set(scopesOf(known.scopes));
    write.run(
      JSON.stringify(scopesOf(row.scopes).filter((scope) => allowed.has(scope))),
      Math.min(row.expiresAt, known.expiresAt),
      Math.min(row.confirms, known.confirms),
      Math.min(row.notifications, known.notifications),
      Math.max(row.signs, known.signs),
      row.id,
    );
    if (row.credential && !(known.credential && row.credential.equals(known.credential)))
      forget.run(row.id);
  }
  // A window to register a credential was opened for that moment, not for this one.
  next.prepare('update remote_devices set webauthn_window_until = null').run();
}

/**
 * A push goes to an address, and whoever has it reads what comes. One that the device gave up or
 * replaced after the backup does not come back. The app of the phone subscribes again when it opens.
 */
function dropOldAddresses(current: Database.Database, next: Database.Database): void {
  const all = `select device_id as id, endpoint, p256dh, auth from remote_push_subscriptions`;
  type Address = { id: string; endpoint: string; p256dh: Buffer; auth: Buffer };
  const now = new Map(
    current
      .prepare<[], Address>(all)
      .all()
      .map((row) => [row.id, row]),
  );
  const forget = next.prepare('delete from remote_push_subscriptions where device_id = ?');
  for (const { id, endpoint, p256dh, auth } of next.prepare<[], Address>(all).all()) {
    const own = now.get(id);
    if (own?.endpoint === endpoint && own.p256dh.equals(p256dh) && own.auth.equals(auth)) continue;
    forget.run(id);
  }
}

export const restoreSeal: RestoreSeal = {
  countRestore: (current, next) => toRevoke(current, next).length,
  sealRestore(current, next, { now, eventId }) {
    if (!hasDevices(next)) return { revoked: 0 };
    const ids = toRevoke(current, next);
    const revoke = next.prepare(
      "update remote_devices set state = 'revoked', revoked_at = ? where id = ?",
    );
    const forget = next.prepare('delete from remote_push_subscriptions where device_id = ?');
    const tell = next.prepare(
      `insert into events (id, name, at, principal, entity_kind, entity_id, audit, payload)
       values (?, 'remote.device_revoked', ?, 'local-desktop', 'device', ?, 1, ?)`,
    );
    for (const id of ids) {
      revoke.run(now, id);
      forget.run(id);
      tell.run(eventId(), now, id, JSON.stringify({ deviceId: id, reason: 'restore' }));
    }
    // Without a readable registry every device is revoked, so nothing is left to narrow.
    if (current && kept(current) && hasDevices(current)) {
      narrow(current, next);
      dropOldAddresses(current, next);
    }
    next.prepare('delete from remote_pairings').run();
    return { revoked: ids.length };
  },
};
