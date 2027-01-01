import type { CoreHello } from '../transport/noise-channel';

/**
 * A shell and a Core of two builds (L24 §6, L30 §4.1): the service worker of the new build takes
 * over and the page loads again before the first call. Once for each build of the Core, because a
 * relay can go on serving an older shell than the one the Core came with.
 */
export interface UpdateDeps {
  buildId: string;
  /** Lives as long as the tab. */
  marks: Pick<Storage, 'getItem' | 'setItem'>;
  /** Whether a worker with another shell took over. */
  takeOver(): Promise<boolean>;
  reload(): void;
}

export function createShellUpdate(name: string, deps: UpdateDeps) {
  return async (hello: Pick<CoreHello, 'coreBuildId'>): Promise<'stay' | 'leave'> => {
    if (hello.coreBuildId === deps.buildId) return 'stay';
    if (deps.marks.getItem(name) === hello.coreBuildId) return 'stay';
    deps.marks.setItem(name, hello.coreBuildId);
    if (!(await deps.takeOver().catch(() => false))) return 'stay';
    deps.reload();
    return 'leave';
  };
}

/** What a page says to the worker that waits. */
export const TAKE_OVER = 'koda-take-over';
/** The Core closes a phone that says nothing for 5 s, and a slow network may take longer. */
export const UPDATE_MS = 20_000;

/**
 * Asks the server for its worker and lets a newer one in. The worker of the build that already runs
 * is no update, so nothing happens when the server still has the old one.
 */
export async function takeOver(
  container: ServiceWorkerContainer,
  within: number = UPDATE_MS,
): Promise<boolean> {
  const registration = await container.getRegistration();
  if (!registration) return false;
  await registration.update();
  const next = registration.waiting ?? registration.installing;
  if (!next) return false;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => done(false), within);
    function done(active: boolean): void {
      clearTimeout(timer);
      next?.removeEventListener('statechange', changed);
      resolve(active);
    }
    function changed(): void {
      if (next?.state === 'installed') next.postMessage(TAKE_OVER);
      else if (next?.state === 'activated') done(true);
      else if (next?.state === 'redundant') done(false);
    }
    next.addEventListener('statechange', changed);
    changed();
  });
}

/** The first visit has no worker. The page does not wait for it. */
export async function installShell(container: ServiceWorkerContainer | undefined): Promise<void> {
  await container?.register('./sw.js', { scope: './', updateViaCache: 'none' });
}
