import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { app, autoUpdater, net, session } from 'electron';
import type * as Library from 'electron-updater';
import type * as Adapter from 'electron-updater/out/AppAdapter';
import { KodaError } from '@koda/contracts/errors';
import type { MainClock } from '../crash-history';
import { appImageInstaller } from './appimage';
import type { UpdatableBuild } from './build';
import type { Answer, Open } from './fetch';
import { libraryInstaller } from './library';
import type { Installer } from './ports';

/** What `Squirrel.Mac` may need to unpack and check the new app. */
const SQUIRREL_MS = 3 * 60 * 1_000;

/** Over the proxy of the system, in a session of its own that keeps nothing (L03 §5.8). */
export const openUrl: Open = async (url, signal) => {
  const own = session.fromPartition('koda-updates', { cache: false });
  await own.setProxy({ mode: 'system' });
  return new Promise<Answer>((resolve, reject) => {
    const request = net.request({
      ...{ url, session: own, redirect: 'manual', credentials: 'omit', cache: 'no-store' },
      // No handler of the app takes part, and a page cannot reach this.
      bypassCustomProtocolHandlers: true,
    });
    request.setHeader('User-Agent', 'Koda');
    const stop = () => {
      request.abort();
      reject(new Error('aborted'));
    };
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    request.on('error', reject);
    request.on('redirect', (status, _method, location) => {
      // Whoever asked decides about the next address.
      resolve({ status, location, body: nothing() });
      request.abort();
    });
    request.on('response', (response) => {
      const status = response.statusCode;
      // For as long as nobody reads it. Without a listener an error of it would end main (R5751).
      const body = response as unknown as Readable;
      body.on('error', () => undefined);
      resolve({ status, body: status === 200 ? until(body, () => request.abort()) : nothing() });
      // Every other answer is refused by its number, and its body would keep the connection.
      if (status !== 200) request.abort();
    });
    request.end();
  });
};

async function* nothing(): AsyncGenerator<Uint8Array> {}

/** The body, and the end of the request when nobody wants more of it. */
async function* until(body: Readable, end: () => void): AsyncGenerator<Uint8Array> {
  try {
    for await (const piece of body) yield piece as Uint8Array;
  } finally {
    end();
  }
}

/** What installs on this system, or nothing in the mode that only tells. */
export async function desktopInstaller(
  build: UpdatableBuild,
  page: string,
  clock: MainClock,
  log: (message: string) => void,
): Promise<Installer | undefined> {
  if (build.mode !== 'install') return undefined;
  const { platform, arch } = build.manifest;
  if (build.appImage) {
    const installer = appImageInstaller({
      ...{ open: openUrl, page, publicKey: build.publicKey, arch, file: build.appImage, log },
      relaunch: (execPath) => app.relaunch({ execPath, args: [] }),
      quit: () => app.quit(),
    });
    // What a Koda that was killed left beside the app.
    await installer.discard().catch(() => undefined);
    return installer;
  }
  if (platform === 'linux') return undefined;
  // Loaded here and not above: a build that only tells has no use for it. With `import()` Node would
  // read `autoUpdater`, whose getter makes a second updater.
  const load = createRequire(import.meta.url);
  const library = load('electron-updater') as typeof Library;
  const { getAppCacheDir } = load('electron-updater/out/AppAdapter') as typeof Adapter;
  const own = session.fromPartition('electron-updater', { cache: false });
  await own.setProxy({ mode: 'system' });
  own.webRequest.onBeforeRequest((request, answer) =>
    answer({ cancel: !request.url.startsWith('https:') }),
  );
  return libraryInstaller({
    updater: platform === 'darwin' ? new library.MacUpdater() : new library.NsisUpdater(),
    ...{ platform, page, log },
    configFile: join(process.resourcesPath, 'app-update.yml'),
    ...(platform === 'darwin' ? { handToSystem: () => squirrel(clock) } : {}),
    discard: () =>
      rm(join(getAppCacheDir(), 'koda-updater', 'pending'), {
        recursive: true,
        force: true,
      }),
  });
}

/** Squirrel takes the file from the library and refuses one that another team signed. */
function squirrel(clock: MainClock): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (error?: KodaError) => {
      cancel();
      autoUpdater.off('update-downloaded', onDone);
      autoUpdater.off('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onDone = () => settle();
    const onError = () => settle(new KodaError('update.install_failed'));
    const cancel = clock.setTimer(SQUIRREL_MS, onError);
    autoUpdater.on('update-downloaded', onDone);
    autoUpdater.on('error', onError);
    autoUpdater.checkForUpdates();
  });
}
