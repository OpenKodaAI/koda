import type { RandomBytes } from '@koda/noise';
import { DeviceIdSchema } from '@koda/contracts/entities/remote';
import { publishEvent, type Db, type EventPublisher } from '../db';
import { KodaError, isKodaError, type CancelTimer, type Clock, type Logger } from '../kernel';
import { TEXT_MAX, isPublicKey, sealPush } from './push-cipher';
import { createPushRows, type PushRow } from './push-rows';
import type {
  DeviceParticipant,
  DeviceRegistry,
  PushMessage,
  PushTransport,
  RemotePush,
  RemoteSecrets,
} from './ports';
import { vapidKey, type VapidKey } from './vapid';

/** Web Push to the devices (L24 §5.10). What is worth one is L25's to say. */

export const EVERY_MS = 2 * 60_000;
/** How long a push service keeps a message for a phone that is off. */
const TTL_S = 60 * 60;
const NAME_MAX = 120;
const TEST: PushMessage = {
  itemId: 'push-test',
  titleKey: 'inbox.push_test',
  titleParams: {},
  href: '/inbox',
};

export interface PushDeps extends EventPublisher {
  db: Db;
  clock: Clock;
  logger: Logger;
  random: RandomBytes;
  secrets: RemoteSecrets;
  devices: Pick<DeviceRegistry, 'get'> & { list(): readonly { id: string }[] };
  transport: PushTransport;
  /** Remote access is on. A phone that cannot reach Koda is not called to it. */
  enabled(): boolean;
}
interface Waiting {
  readonly messages: {
    message: PushMessage;
    wanted: () => boolean;
    ended: (deviceId: string, delivered: boolean) => void;
  }[];
  readonly cancel: CancelTimer;
}

/**
 * Only these four, and of the parameters only the name (L24 §5.10). A push service takes one record,
 * so a link that is too long becomes the list, where the item is.
 */
function payloadOf({ itemId, titleKey, titleParams, href }: PushMessage): Buffer {
  const { agent } = titleParams;
  const name = typeof agent === 'string' ? { agent: agent.slice(0, NAME_MAX) } : {};
  const bytes = (to: string) =>
    Buffer.from(JSON.stringify({ itemId, titleKey, titleParams: name, href: to }));
  const whole = bytes(href);
  return whole.length <= TEXT_MAX ? whole : bytes(TEST.href);
}

export function createPush(deps: PushDeps) {
  const { db, clock, secrets } = deps;
  const rows = createPushRows(db);
  const waiting = new Map<string, Waiting>();
  const triedAt = new Map<string, number>();
  let key: VapidKey | undefined;
  let stopped = false;

  function readKey(): VapidKey | undefined {
    if (key || !secrets.unlocked()) return key;
    const stored = secrets.read('vapid_private_key');
    if (stored !== undefined) key = vapidKey(Buffer.from(stored, 'base64url'));
    return key;
  }
  /** The subscription of a device that may get one now. */
  function eligible(deviceId: string): PushRow | undefined {
    if (stopped || !deps.enabled()) return undefined;
    const device = deps.devices.get(deviceId);
    return device?.state === 'active' && device.notifications ? rows.get(deviceId) : undefined;
  }

  /** What the push service says about the subscription. */
  async function send(row: PushRow, message: PushMessage): Promise<'took' | 'gone' | 'failed'> {
    const own = readKey();
    if (!own) return 'failed';
    const fresh = { secret: deps.random(32), salt: deps.random(16) };
    try {
      const { status } = await deps.transport.post(row.endpoint, {
        headers: {
          authorization: own.authorization(row.endpoint, clock.now()),
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: TTL_S.toString(),
          urgency: 'high',
        },
        body: sealPush(payloadOf(message), row, fresh),
      });
      if (status >= 200 && status < 300) return 'took';
      return status === 404 || status === 410 ? 'gone' : 'failed';
    } catch (error) {
      // The address is not one that Koda sends to any more (L24 §5.10).
      const refused = ['net.ssrf_blocked', 'net.blocked_scheme'];
      if (isKodaError(error) && refused.includes(error.code)) return 'gone';
      const code = isKodaError(error) ? error.code : 'core.internal';
      deps.logger.warn('push not delivered', { deviceId: row.deviceId, code });
      return 'failed';
    }
  }
  async function deliver(row: PushRow, message: PushMessage): Promise<boolean> {
    const result = await send(row, message);
    if (stopped) return result === 'took';
    db.write((tx) => {
      if (result !== 'took') rows[result](tx, row);
      // The two minutes start at the last real one, also after a restart.
      else if (message !== TEST) rows.took(tx, row, clock.now());
      publishEvent(
        deps,
        tx,
        'remote.push_sent',
        'system',
        {
          deviceId: DeviceIdSchema.parse(row.deviceId),
          itemId: message === TEST ? null : message.itemId,
          delivered: result === 'took',
        },
        { entityKind: 'device', entityId: row.deviceId },
      );
    });
    return result === 'took';
  }

  /** The two minutes are over. The newest that still needs the person goes, and says enough. */
  function late(deviceId: string): void {
    const messages = waiting.get(deviceId)?.messages ?? [];
    waiting.delete(deviceId);
    const row = eligible(deviceId);
    const asked = messages.filter(({ wanted }) => wanted());
    const last = asked.at(-1);
    if (!row || !last) return;
    void hand(row, last.message, (delivered) => {
      for (const { ended } of asked) ended(deviceId, delivered);
    });
  }
  async function hand(row: PushRow, message: PushMessage, ended: (took: boolean) => void) {
    triedAt.set(row.deviceId, clock.now());
    try {
      const took = await deliver(row, message);
      ended(took);
      return took;
    } catch (error) {
      deps.logger.error('push failed', { error });
      return false;
    }
  }
  function drop(deviceId: string): void {
    waiting.get(deviceId)?.cancel();
    waiting.delete(deviceId);
  }

  const port: RemotePush = {
    async push(message, wanted = () => true, ended = () => undefined) {
      const sends: Promise<boolean>[] = [];
      for (const { id } of deps.devices.list()) {
        const row = eligible(id);
        if (!row) continue;
        const last = Math.max(triedAt.get(id) ?? 0, row.lastOkAt ?? 0);
        // A clock that was set back would hold it for as long.
        const wait = Math.min(EVERY_MS, last + EVERY_MS - clock.now());
        const before = waiting.get(id);
        if (before) before.messages.push({ message, wanted, ended });
        else if (wait > 0) {
          const cancel = clock.setTimer(wait, () => late(id));
          waiting.set(id, { messages: [{ message, wanted, ended }], cancel });
        } else sends.push(hand(row, message, (took) => ended(id, took)));
      }
      const results = await Promise.all(sends);
      return { delivered: results.filter(Boolean).length };
    },
  };
  const participant: DeviceParticipant = {
    revoked: (tx, deviceId) => void rows.remove(tx, deviceId),
    ended: drop,
  };

  return {
    ...port,
    participant,
    /** Makes the key once. The device needs its public part before it can subscribe. */
    async prepare(): Promise<void> {
      if (readKey() || !secrets.unlocked()) return;
      const secret = deps.random(32);
      await secrets.write('vapid_private_key', Buffer.from(secret).toString('base64url'));
      readKey();
    },
    publicKey: () => readKey()?.publicKey,

    async subscribe(
      deviceId: string,
      input: { endpoint: string; p256dh: string; auth: string },
    ): Promise<void> {
      const url = URL.parse(input.endpoint);
      const p256dh = Buffer.from(input.p256dh, 'base64url');
      const auth = Buffer.from(input.auth, 'base64url');
      const fits =
        url?.protocol === 'https:' &&
        url.port === '' &&
        url.username === '' &&
        url.password === '' &&
        auth.length === 16 &&
        isPublicKey(p256dh);
      if (!fits) throw new KodaError('remote.push_invalid');
      try {
        await deps.transport.check(url.href);
      } catch (error) {
        // No network here says nothing about the address, and the phone can ask again.
        if (isKodaError(error) && error.code === 'net.unreachable') throw error;
        throw new KodaError('remote.push_invalid');
      }
      if (deps.devices.get(deviceId)?.state !== 'active')
        throw new KodaError('remote.device_revoked');
      db.write((tx) => rows.save(tx, { deviceId, endpoint: url.href, p256dh, auth }, clock.now()));
    },
    unsubscribe(deviceId: string): void {
      drop(deviceId);
      db.write((tx) => rows.remove(tx, deviceId));
    },
    /** Somebody at the desktop waits for it, so it does not wait and does not count. */
    async test(deviceId: string): Promise<{ delivered: boolean }> {
      if (!deps.devices.get(deviceId)) throw new KodaError('remote.device_not_found');
      const row = eligible(deviceId);
      return { delivered: row !== undefined && (await deliver(row, TEST)) };
    },
    stop(): void {
      stopped = true;
      for (const id of [...waiting.keys()]) drop(id);
    },
  };
}
export type Push = ReturnType<typeof createPush>;
