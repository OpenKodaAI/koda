import type { KodaClient } from '@koda/contracts/rpc';
import { fromBase64Url, toBase64Url } from './bytes';

/** Notifications of this phone (L24 §5.10). The browser of the phone picks the push service. */
export type PushState = 'unsupported' | 'blocked' | 'off' | 'on';

const manager = async (): Promise<PushManager | undefined> => {
  const registration = await navigator.serviceWorker?.getRegistration();
  return registration?.pushManager;
};

export async function pushState(): Promise<PushState> {
  const push = typeof Notification === 'undefined' ? undefined : await manager();
  if (!push) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const subscription = Notification.permission === 'granted' && (await push.getSubscription());
  return subscription ? 'on' : 'off';
}

async function tell(client: KodaClient, subscription: PushSubscription): Promise<void> {
  const key = (name: PushEncryptionKeyName) => {
    const value = subscription.getKey(name);
    return value ? toBase64Url(value) : '';
  };
  const { endpoint } = subscription;
  await client.remote.push.subscribe({ endpoint, p256dh: key('p256dh'), auth: key('auth') });
}

/** Only from a tap: a browser asks the person then and at no other time. */
export async function turnPushOn(client: KodaClient): Promise<PushState> {
  if ((await Notification.requestPermission()) !== 'granted') return pushState();
  const push = await manager();
  const { vapidPublicKey } = await client.remote.status({});
  const applicationServerKey = fromBase64Url(vapidPublicKey ?? '');
  if (!push || !applicationServerKey?.length) return 'unsupported';
  await tell(client, await push.subscribe({ userVisibleOnly: true, applicationServerKey }));
  return 'on';
}

export async function turnPushOff(client: KodaClient): Promise<PushState> {
  await client.remote.push.unsubscribe({});
  await (await (await manager())?.getSubscription())?.unsubscribe();
  return pushState();
}

/** A push service drops an address after a while, and the Core forgets it with the next message. */
export async function refreshPush(client: KodaClient): Promise<void> {
  if ((await pushState()) !== 'on') return;
  const subscription = await (await manager())?.getSubscription();
  if (subscription) await tell(client, subscription);
}
