import type { Id } from '@koda/contracts/ids';
import type { KodaClient } from '@koda/contracts/rpc';
import type { DeviceView } from '@koda/contracts/views/remote';
import type { OwnDevice } from './store';

/** L24 §9: the banner of the last three days. */
export const EXPIRY_NOTICE_MS = 3 * 24 * 60 * 60_000;

export function ownDevice(row: DeviceView): OwnDevice {
  const { id, name, expiresAt, confirmOnDevice, webauthnRegistered, scopes } = row;
  const [canApprove, canChat] = [scopes.includes('approve'), scopes.includes('chat')];
  return { id, name, expiresAt, confirmOnDevice, webauthnRegistered, canApprove, canChat };
}

/**
 * The row of this phone. `remote.devices.list` needs the scope `manage`, and most phones do not have
 * it. An update of the own row that changes nothing is allowed to each and answers with it (R4911).
 */
export async function readOwnDevice(client: KodaClient, id: string): Promise<OwnDevice> {
  const { value } = await client.remote.devices.update({ id: id as Id<'dev'> });
  return ownDevice(value);
}

/** Days that are left, or undefined while there is no reason to say anything. */
export function daysLeft(own: Pick<OwnDevice, 'expiresAt'>, now: number): number | undefined {
  if (own.expiresAt === null) return undefined;
  const left = Date.parse(own.expiresAt) - now;
  if (!(left <= EXPIRY_NOTICE_MS)) return undefined;
  return Math.max(0, Math.ceil(left / (24 * 60 * 60_000)));
}
