import type * as z from 'zod';
import { PairingProgressSchema } from '@koda/contracts/entities/remote';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { DevicePlatform, PairingState } from '@koda/contracts/views/remote';
import type { Db, WriteTx } from '../db';
import { toIso } from '../kernel';
import { readScopes } from './device-rows';

/** The table `remote_pairings` (L24 §2.2). It holds the hash of the token, never the token. */

export interface PairingRecord {
  readonly id: string;
  readonly scopes: readonly DeviceScope[];
  readonly state: PairingState;
  readonly key: Uint8Array | null;
  readonly name: string | null;
  readonly platform: DevicePlatform | null;
  readonly sas: string | null;
  readonly deviceId: string | null;
  /** The room of this host, or null for the one of this Core. */
  readonly hostId: string | null;
  readonly expiresAt: number;
}
interface Row {
  id: string;
  scopes: string;
  state: PairingState;
  claimed_public_key: Uint8Array | null;
  claimed_name: string | null;
  claimed_platform: DevicePlatform | null;
  sas: string | null;
  device_id: string | null;
  host_id: string | null;
  expires_at: number;
}
const COLUMNS = `id, scopes, state, claimed_public_key, claimed_name, claimed_platform, sas,
  device_id, host_id, expires_at`;
const recordOf = (row: Row): PairingRecord => ({
  id: row.id,
  scopes: readScopes(row.scopes),
  state: row.state,
  key: row.claimed_public_key,
  name: row.claimed_name,
  platform: row.claimed_platform,
  sas: row.sas,
  deviceId: row.device_id,
  hostId: row.host_id,
  expiresAt: row.expires_at,
});

export interface Claim {
  key: Uint8Array;
  name: string;
  platform: DevicePlatform;
  sas: string;
}

export function createPairingRows(db: Db) {
  const get = db.conn.prepare<[string], Row>(`select ${COLUMNS} from remote_pairings where id = ?`);
  const byToken = db.conn.prepare<[Uint8Array], Row>(
    `select ${COLUMNS} from remote_pairings where token_hash = ?`,
  );
  const live = db.conn.prepare<[], Row>(
    `select ${COLUMNS} from remote_pairings where state in ('open', 'claimed')`,
  );
  const read = (row: Row | undefined) => row && recordOf(row);
  return {
    get: (id: string) => read(get.get(id)),
    byTokenHash: (hash: Uint8Array) => read(byToken.get(hash)),
    live: () => read(live.get()),
    insert(
      { conn }: WriteTx,
      row: {
        id: string;
        tokenHash: Uint8Array;
        scopes: readonly DeviceScope[];
        days: number | null;
        hostId: string | null;
        now: number;
        expiresAt: number;
      },
    ): void {
      conn
        .prepare(
          `insert into remote_pairings
             (id, token_hash, scopes, expires_in_days, host_id, created_at, expires_at)
           values (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          ...[row.id, row.tokenHash, JSON.stringify(row.scopes), row.days],
          ...[row.hostId, row.now, row.expiresAt],
        );
    },
    claim({ conn }: WriteTx, id: string, claim: Claim): void {
      conn
        .prepare(
          `update remote_pairings set state = 'claimed', claimed_public_key = ?, claimed_name = ?,
             claimed_platform = ?, sas = ? where id = ? and state = 'open'`,
        )
        .run(claim.key, claim.name, claim.platform, claim.sas, id);
    },
    finish({ conn }: WriteTx, id: string, state: PairingState, deviceId: string | null): void {
      conn
        .prepare(
          // Without a device nobody owns the credential that the phone registered.
          `update remote_pairings set state = @state, device_id = @deviceId,
             webauthn_json = case when @deviceId is null then null else webauthn_json end where id = @id`,
        )
        .run({ state, deviceId, id });
    },
    prune({ conn }: WriteTx, before: number): void {
      conn
        .prepare(
          "delete from remote_pairings where created_at < ? and state not in ('open', 'claimed')",
        )
        .run(before);
    },
  };
}

export type PairingProgress = z.output<typeof PairingProgressSchema>;
export const progressOf = (row: PairingRecord): PairingProgress =>
  PairingProgressSchema.parse({
    pairingId: row.id,
    state: row.state,
    expiresAt: toIso(row.expiresAt),
    ...(row.sas === null ? {} : { sas: row.sas }),
    ...(row.name === null ? {} : { name: row.name }),
    ...(row.platform === null ? {} : { platform: row.platform }),
    ...(row.deviceId === null ? {} : { deviceId: row.deviceId }),
  });
