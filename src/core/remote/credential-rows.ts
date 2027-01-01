import * as z from 'zod';
import type { Db, WriteTx } from '../db';
import type { Credential } from './webauthn';

/** The biometric credential on `remote_devices`, and the one that waits on a pairing (L24 §2.1, §2.2). */

interface Row {
  webauthn_cred_id: Uint8Array | null;
  webauthn_public_key: Uint8Array | null;
  webauthn_sign_count: number;
  webauthn_window_until: number | null;
}
const Bytes = z.string().regex(/^[A-Za-z0-9_-]+$/);
const Waiting = z.strictObject({ id: Bytes, publicKey: Bytes, signCount: z.int().min(0) });
const url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const bytesOf = (text: string) => Uint8Array.from(Buffer.from(text, 'base64url'));

function readWaiting(text: string | null | undefined): Credential | undefined {
  if (!text) return undefined;
  try {
    const { id, publicKey, signCount } = Waiting.parse(JSON.parse(text));
    return { id: bytesOf(id), publicKey: bytesOf(publicKey), signCount };
  } catch {
    // A damaged row is no credential. The device can register one from the desktop.
    return undefined;
  }
}

export function createCredentialRows(db: Db) {
  const row = db.conn.prepare<[string], Row>(
    `select webauthn_cred_id, webauthn_public_key, webauthn_sign_count, webauthn_window_until
     from remote_devices where id = ?`,
  );
  const waiting = db.conn
    .prepare<[string], string | null>('select webauthn_json from remote_pairings where id = ?')
    .pluck();
  return {
    get(deviceId: string): Credential | undefined {
      const found = row.get(deviceId);
      if (!found?.webauthn_cred_id || !found.webauthn_public_key) return undefined;
      return {
        id: found.webauthn_cred_id,
        publicKey: found.webauthn_public_key,
        signCount: found.webauthn_sign_count,
      };
    },
    /** 0 when no window is open. */
    windowUntil: (deviceId: string): number => row.get(deviceId)?.webauthn_window_until ?? 0,
    setWindow({ conn }: WriteTx, deviceId: string, until: number | null): void {
      conn
        .prepare('update remote_devices set webauthn_window_until = ? where id = ?')
        .run(until, deviceId);
    },
    save({ conn }: WriteTx, deviceId: string, credential: Credential): void {
      conn
        .prepare(
          `update remote_devices set webauthn_cred_id = ?, webauthn_public_key = ?,
             webauthn_sign_count = ? where id = ?`,
        )
        .run(credential.id, credential.publicKey, credential.signCount, deviceId);
    },
    count({ conn }: WriteTx, deviceId: string, signCount: number): void {
      conn
        .prepare('update remote_devices set webauthn_sign_count = ? where id = ?')
        .run(signCount, deviceId);
    },
    clear({ conn }: WriteTx, deviceId: string): void {
      conn
        .prepare(
          `update remote_devices set confirm_on_device = 0, webauthn_cred_id = null,
             webauthn_public_key = null, webauthn_sign_count = 0, webauthn_window_until = null
           where id = ?`,
        )
        .run(deviceId);
    },
    waiting: (pairingId: string) => readWaiting(waiting.get(pairingId)),
    keep({ conn }: WriteTx, pairingId: string, credential: Credential | null): void {
      const text = credential && {
        id: url(credential.id),
        publicKey: url(credential.publicKey),
        signCount: credential.signCount,
      };
      conn
        .prepare('update remote_pairings set webauthn_json = ? where id = ?')
        .run(text && JSON.stringify(text), pairingId);
    },
  };
}
