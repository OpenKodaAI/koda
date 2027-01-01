import { getDataLayer } from '../data/runtime';
import { pairingFragment } from './address';
import { phoneRuntime, type PhoneRuntime } from './runtime';
import { safeRoute } from './route';
import { startPhoneSession, type PhoneSession } from './session';
import { installShell } from './shell-update';
import { pushState, turnPushOff, turnPushOn, type PushState } from './push';

export type { PhoneRuntime } from './runtime';
export type { PhoneSession } from './session';
export type { OwnDevice, PairingView, PhoneView } from './store';
export type { AnswerAccess } from './answer-access';
export type { PushState } from './push';
export { daysLeft } from './own-device';
export { canConfirm } from './biometric';
export { useAnswerAccess, useAnsweredBy, usePhone, type AnsweredBy } from './hooks';

let session: PhoneSession | undefined;

/** What the app does with this phone. Undefined on every other target, whose build drops it. */
export function phone(): { runtime: PhoneRuntime; session: PhoneSession } | undefined {
  if (__KODA_TARGET__ !== 'pwa') return undefined;
  const runtime = phoneRuntime();
  session ??= startPhoneSession(getDataLayer(), runtime);
  return { runtime, session };
}

/** The start of the phone's app: what it keeps or the code in the address, then its worker. */
export function startPhone(open: (route: string) => void): void {
  const here = phone();
  if (!here) return;
  void here.runtime.start(pairingFragment);
  const container = navigator.serviceWorker as ServiceWorkerContainer | undefined;
  installShell(container).catch(() => undefined);
  // The tap on a notification while the app is open (L24 §5.10).
  container?.addEventListener('message', ({ data }: MessageEvent<{ open?: unknown } | null>) => {
    if (typeof data?.open === 'string') open(safeRoute(data.open));
  });
}

export const phonePush = {
  state: pushState,
  /** Only from a tap. */
  set: (on: boolean): Promise<PushState> =>
    (on ? turnPushOn : turnPushOff)(getDataLayer().transport.client),
};
