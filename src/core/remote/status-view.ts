import type { RemoteStatus } from '@koda/contracts/views/remote';
import { toIso, type KodaError } from '../kernel';
import type { RemoteServer } from './server';
import type { RemoteValues } from './settings';

/** `remote.status` (L24 §3.1): what is set, and what is true of the server now. */
export function statusOf(
  values: RemoteValues,
  { state, front, error, relay }: Pick<RemoteServer, 'state' | 'front' | 'error' | 'relay'>,
  now: {
    listening: boolean;
    connections: number;
    vapidPublicKey: string | undefined;
    roomId: string | undefined;
  },
): RemoteStatus {
  const { publicOrigin, tunnelClientHeader, relayUrl } = values;
  return {
    enabled: values.enabled,
    state,
    reach: values.reach,
    urls: now.listening && front ? [front.address.origin] : [],
    port: values.port,
    ...(publicOrigin === null ? {} : { publicOrigin }),
    ...(tunnelClientHeader === null ? {} : { tunnelClientHeader }),
    keepAwake: values.keepAwake,
    deviceLifetimeDays: values.deviceLifetimeDays,
    ...(front?.certificate
      ? {
          tls: {
            fingerprint: front.certificate.fingerprint,
            expiresAt: toIso(front.certificate.expiresAt),
          },
        }
      : {}),
    ...(relayUrl === null
      ? {}
      : {
          relay: {
            url: relayUrl,
            ...(now.roomId === undefined ? {} : { roomId: now.roomId }),
            state: relay ?? 'off',
          },
        }),
    connections: now.connections,
    ...(now.vapidPublicKey === undefined ? {} : { vapidPublicKey: now.vapidPublicKey }),
    ...(error ? { error: errorRef(error) } : {}),
  };
}

function errorRef(error: KodaError): NonNullable<RemoteStatus['error']> {
  const { params } = error.messageRef;
  const plain = Object.entries(params ?? {}).filter(
    (entry): entry is [string, string | number] =>
      typeof entry[1] === 'string' || typeof entry[1] === 'number',
  );
  return {
    key: error.code,
    ...(plain.length > 0 ? { params: Object.fromEntries(plain) } : {}),
  };
}
