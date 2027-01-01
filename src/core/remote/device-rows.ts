import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { DeviceScopeSchema, DeviceViewSchema } from '@koda/contracts/entities/remote';
import type { DevicePlatform } from '@koda/contracts/views/remote';
import type { Principal } from '@koda/contracts/principal';
import type { Db, WriteTx } from '../db';
import { toIso } from '../kernel';
import { shownEnd } from './lifetime';
import { standsAt } from './addresses';
import type { DeviceRecord } from './ports';

/** The table `remote_devices` (L24 §2.1). A row keeps the public key only. */

interface Row {
  id: string;
  name: string;
  platform: DevicePlatform;
  public_key: Uint8Array;
  origin: string;
  scopes: string;
  state: DeviceRecord['state'];
  notifications: number;
  confirm_on_device: number;
  has_credential: number;
  host_id: string | null;
  paired_at: number;
  expires_at: number;
  last_seen_at: number | null;
  last_source: string | null;
}
const COLUMNS = `id, name, platform, public_key, origin, scopes, state, notifications,
  confirm_on_device, webauthn_cred_id is not null as has_credential, host_id, paired_at, expires_at,
  last_seen_at, last_source`;

/** A row that somebody damaged gives nothing. */
const Scopes = z.array(DeviceScopeSchema).catch([]);
export function readScopes(text: string): DeviceRecord['scopes'] {
  try {
    return Scopes.parse(JSON.parse(text));
  } catch {
    return [];
  }
}

const recordOf = (row: Row): DeviceRecord => ({
  id: row.id,
  name: row.name,
  platform: row.platform,
  origin: row.origin,
  scopes: readScopes(row.scopes),
  state: row.state,
  notifications: row.notifications === 1,
  confirmOnDevice: row.confirm_on_device === 1,
  webauthnRegistered: row.has_credential === 1,
  hostId: row.host_id,
  pairedAt: row.paired_at,
  lastSeenAt: row.last_seen_at,
  lastSource: row.last_source,
  expiresAt: row.expires_at,
});

export type NewDevice = Pick<
  DeviceRecord,
  'id' | 'name' | 'platform' | 'origin' | 'scopes' | 'hostId' | 'pairedAt' | 'expiresAt'
> & { publicKey: Uint8Array };

export function createDeviceRows(db: Db) {
  const one = db.conn.prepare<[string], Row>(`select ${COLUMNS} from remote_devices where id = ?`);
  const all = db.conn.prepare<[], Row>(
    `select ${COLUMNS} from remote_devices order by paired_at desc, id desc`,
  );
  return {
    get: (id: string): DeviceRecord | undefined => {
      const row = one.get(id);
      return row && recordOf(row);
    },
    all: () => all.all().map(recordOf),
    /** Every key is compared, and each in constant time. */
    byKey(key: Uint8Array): DeviceRecord | undefined {
      let found: Row | undefined;
      for (const row of all.all())
        if (row.public_key.length === key.length && timingSafeEqual(row.public_key, key))
          found = row;
      return found && recordOf(found);
    },
    keyOf: db.conn
      .prepare<[string], Uint8Array>('select public_key from remote_devices where id = ?')
      .pluck(),
    ofHost: (hostId: string) =>
      all
        .all()
        .filter(({ host_id }) => host_id === hostId)
        .map(recordOf),
    due: db.conn
      .prepare<[number], string>(
        "select id from remote_devices where state = 'active' and expires_at <= ?",
      )
      .pluck(),
    insert({ conn }: WriteTx, device: NewDevice): void {
      conn
        .prepare(
          `insert into remote_devices
             (id, name, platform, public_key, origin, scopes, host_id, paired_at, expires_at)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          device.id,
          device.name,
          device.platform,
          device.publicKey,
          device.origin,
          JSON.stringify(device.scopes),
          device.hostId,
          device.pairedAt,
          device.expiresAt,
        );
    },
    save({ conn }: WriteTx, device: DeviceRecord): void {
      conn
        .prepare(
          `update remote_devices set name = ?, scopes = ?, state = ?, notifications = ?,
             confirm_on_device = ?, expires_at = ? where id = ?`,
        )
        .run(
          device.name,
          JSON.stringify(device.scopes),
          device.state,
          Number(device.notifications),
          Number(device.confirmOnDevice),
          device.expiresAt,
          device.id,
        );
    },
    remove({ conn }: WriteTx, id: string): void {
      conn.prepare('delete from remote_push_subscriptions where device_id = ?').run(id);
      conn.prepare('delete from remote_devices where id = ?').run(id);
    },
    revoke({ conn }: WriteTx, id: string, at: number): void {
      conn
        .prepare("update remote_devices set state = 'revoked', revoked_at = ? where id = ?")
        .run(at, id);
      conn.prepare('delete from remote_push_subscriptions where device_id = ?').run(id);
    },
    seen({ conn }: WriteTx, id: string, at: number, source: string | null): void {
      conn
        .prepare('update remote_devices set last_seen_at = ?, last_source = ? where id = ?')
        .run(at, source, id);
    },
  };
}
export type DeviceRows = ReturnType<typeof createDeviceRows>;

export type DeviceView = z.output<typeof DeviceViewSchema>;
/** Where Koda answers now: `origin` is null while that is not known, `relayUrl` without a relay. */
export interface Places {
  origin: string | null;
  relayUrl: string | null;
}
export function deviceView(device: DeviceRecord, caller: Principal, places: Places): DeviceView {
  const { origin, relayUrl } = places;
  // One of the room of a host came through the relay of then (L24b §5.18.1).
  const moved =
    device.hostId === null
      ? origin !== null && !standsAt(device.origin, origin)
      : relayUrl !== null && !standsAt(new URL(relayUrl).origin, device.origin);
  return DeviceViewSchema.parse({
    id: device.id,
    name: device.name,
    platform: device.platform,
    scopes: [...device.scopes],
    state: device.state,
    notifications: device.notifications,
    confirmOnDevice: device.confirmOnDevice,
    webauthnRegistered: device.webauthnRegistered,
    pairedAt: toIso(device.pairedAt),
    lastSeenAt: device.lastSeenAt === null ? null : toIso(device.lastSeenAt),
    lastSource: device.lastSource,
    expiresAt: shownEnd(device.expiresAt),
    current: caller === `device:${device.id}`,
    ...(moved ? { stranded: true } : {}),
    ...(device.hostId === null ? {} : { hostId: device.hostId }),
  });
}
