import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UpdateState } from '@koda/contracts/views/release';
import type { BuildManifest } from '@koda/contracts/build-manifest';
import { BUILT, feedText, packageManifest, releaseKey } from '../../../test/fixtures/updater/feeds';
import { FakeMainClock } from '../fake-core.test-support';
import { updatable } from './build';
import type { Answer, Open } from './fetch';
import { openMemory } from './memory';
import type { Offer } from './machine';
import { feedUrl, type Channel, type System } from './names';
import type { Installer } from './ports';
import { Updates, type UpdateSettings } from './updates';

export const PAGE = 'https://github.com/koda-test/koda';
export const KEY = releaseKey();
/** A day after the build, in seconds: when the first feed is signed. */
export const SEQ = BUILT / 1_000 + 86_400;
export const NAME = 'Koda-1.5.0-x86_64.AppImage';
export const FILE = Buffer.from('the app of version 1.5.0');

export async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  if (bytes.byteLength > 0) yield bytes;
}

/** What GitHub would answer, and every address that was asked. */
export function server() {
  const routes = new Map<string, (signal: AbortSignal) => Answer | Promise<Answer>>();
  const asked: string[] = [];
  const open: Open = (url, signal) => {
    asked.push(url);
    const route = routes.get(url);
    return Promise.resolve(route ? route(signal) : { status: 404, body: once(Buffer.alloc(0)) });
  };
  const put = (url: string, body: string | Uint8Array) =>
    routes.set(url, () => ({ status: 200, body: once(Buffer.from(body)) }));
  return { routes, asked, open, put };
}

/** An installer that records. `finish` ends the download that runs. */
export function fakeInstaller(onQuit = true) {
  const log: string[] = [];
  let settle: { resolve(): void; reject(error: unknown): void } | undefined;
  let report: (bytes: number) => void = () => undefined;
  const installer: Installer = {
    onQuit,
    download(offer: Offer, progress, signal) {
      log.push(`download ${offer.version}`);
      report = progress;
      return new Promise<void>((resolve, reject) => {
        settle = { resolve, reject };
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    },
    prepare: (offer) => (log.push(`prepare ${offer.version}`), Promise.resolve()),
    launch: (restart) => void log.push(`launch ${restart}`),
    discard: () => (log.push('discard'), Promise.resolve()),
  };
  return {
    installer,
    log,
    progress: (bytes: number) => report(bytes),
    finish: () => settle?.resolve(),
    fail: (error: unknown) => settle?.reject(error),
  };
}

export const tick = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

interface Setup {
  manifest?: Partial<BuildManifest>;
  settings?: UpdateSettings | null;
  installer?: Installer | undefined;
  bucket?: number;
  appVersion?: string;
  dir?: string;
}

/** The updater of a package on a fake clock, with a folder of its own. */
export async function setup(options: Setup = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'koda-updates-'));
  mkdirSync(dir, { recursive: true });
  const clock = new FakeMainClock();
  clock.setWall(SEQ * 1_000 + 60_000);
  const appVersion = options.appVersion ?? '1.4.0';
  const manifest = packageManifest(KEY, { version: appVersion, ...options.manifest });
  const build = updatable({
    manifest,
    env: { APPIMAGE: '/apps/Koda.AppImage', APPDIR: '/tmp/.mount_Koda' },
    execPath: '/tmp/.mount_Koda/koda',
  });
  const web = server();
  const lines: string[] = [];
  const log = (line: string) => void lines.push(line);
  const memory = await openMemory({ dataDir: dir, appVersion, build: manifest, log });
  const fake = fakeInstaller();
  const installer = 'installer' in options ? options.installer : fake.installer;
  const told: UpdateState[] = [];
  const updates = new Updates({
    ...{ clock, build, page: PAGE, appVersion, open: web.open, memory, log },
    random: () => 0.5,
    bucket: options.bucket ?? 0,
    installer: build?.mode === 'install' ? installer : undefined,
    tell: (state) => void told.push(state),
  });
  if (options.settings !== null)
    updates.configure(options.settings ?? { auto: true, channel: 'stable' });
  const system: System = { platform: manifest.platform, arch: manifest.arch };

  /** Publishes a feed. Each part of it can be wrong. */
  function publish(
    version: string,
    more: {
      seq?: number;
      channel?: Channel;
      /** The address, when it is not the one of the channel. */
      at?: Channel;
      files?: Record<string, Uint8Array>;
      text?: string;
      comment?: string;
      signature?: string | null;
      staging?: number;
    } = {},
  ) {
    const channel = more.channel ?? 'stable';
    const extra = more.staging === undefined ? {} : { stagingPercentage: more.staging };
    const files = more.files ?? { [NAME.replace('1.5.0', version)]: FILE };
    const text = more.text ?? feedText(version, files, extra);
    const comment = more.comment ?? `koda-feed ${channel} ${version} ${more.seq ?? SEQ}`;
    const url = feedUrl(PAGE, more.at ?? channel, system);
    web.put(url, text);
    const signature = more.signature ?? KEY.sign(Buffer.from(text), comment);
    if (more.signature === null) web.routes.delete(`${url}.minisig`);
    else web.put(`${url}.minisig`, signature);
    return { text, url };
  }
  return {
    ...{ dir, clock, web, lines, memory, updates, told, publish, fake, build },
    states: () => told.map(({ state }) => state),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}
