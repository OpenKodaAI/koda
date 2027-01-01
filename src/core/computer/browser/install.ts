import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserBuild } from '@koda/contracts/browser-builds';
import type { PinnedDownload } from '../../egress-proxy';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../../kernel';
import type { BrowserEngine } from '../ports';
import { unpackArchive, type ZipReader } from './archive';
import { chromiumExecutable, type Channel } from './channels';
import { fetchArchive, StepFailed, type InstallFailure } from './fetch-archive';
import { hasMarker, installFolder, markerPath } from './install-files';

export type EngineChoice = 'playwright-chromium' | Channel;

/** The browser that this computer has or can get (L23 §4.2, §5.1). */
export interface BrowserInstaller {
  /**
   * The browser of the setting. The first use of Chromium installs it. After a failure only the
   * person can start it again.
   */
  ready(): Promise<{ executablePath: string }>;
  install(signal: AbortSignal): Promise<void>;
  status(): ReturnType<BrowserEngine['status']>;
  failure(): InstallFailure | null;
  /** Ends an installation that runs and waits until its files are gone. No other one starts. */
  stop(): Promise<void>;
  /** Removes what an interrupted installation left. */
  sweep(): Promise<void>;
}

export interface InstallerDeps {
  /** `<data dir>/ms-playwright`. */
  root: string;
  /** Beside `root`, so that the last step is a rename. */
  temporaryRoot: string;
  platform: NodeJS.Platform;
  arch: string;
  /** The revision of the bundled library. */
  revision(): string;
  /** The entry of this platform in the build manifest. */
  build(): BrowserBuild | undefined;
  engine(): EngineChoice;
  channel(channel: Channel): string | null;
  download: PinnedDownload;
  zip: ZipReader;
  /** Starts the browser once and reads its version. */
  launches(executablePath: string): Promise<boolean>;
  /** `computer` topic of the change feed. */
  onChange(): void;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
}

const REMOVE = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;
const failed = (reason: InstallFailure) =>
  new KodaError('computer.install_failed', { params: { reason } });

export function createInstaller(deps: InstallerDeps): BrowserInstaller {
  let running: { work: Promise<void>; control: AbortController; waiting: number } | null = null;
  let progress: { pct: number } | null = null;
  let failure: InstallFailure | null = null;
  let stopped = false;

  const target = () => installFolder(deps.root, deps.revision());
  const executable = () => {
    const path = chromiumExecutable(deps.platform, deps.arch);
    return path === null ? null : join(target(), path);
  };
  const installed = () => {
    const path = executable();
    return (
      path !== null &&
      hasMarker(target(), deps.revision()) &&
      (statSync(path, { throwIfNoEntry: false })?.isFile() ?? false)
    );
  };
  const available = () => {
    const build = deps.build();
    return build?.revision === deps.revision() ? build : undefined;
  };
  const show = (pct: number) => {
    if (progress?.pct === pct) return;
    progress = { pct };
    deps.onChange();
  };

  async function run(signal: AbortSignal) {
    const build = available();
    const inside = chromiumExecutable(deps.platform, deps.arch);
    if (!build || inside === null) throw new StepFailed('unavailable');
    const work = join(deps.temporaryRoot, deps.ids.ulid());
    try {
      await mkdir(work, { recursive: true, mode: 0o700 }).catch(() => {
        throw new StepFailed('download');
      });
      const archive = join(work, 'archive.zip');
      const folder = join(work, 'engine');
      await fetchArchive({
        download: deps.download,
        clock: deps.clock,
        build,
        path: archive,
        signal,
        // The last hundredth is for the files and the first start.
        onBytes: (done) => show(Math.floor((done / build.size) * 99)),
      });
      const { zip, platform } = deps;
      await unpackArchive({ zip, archive, folder, platform, signal })
        .then(() => writeFile(markerPath(folder), deps.revision(), { flag: 'wx' }))
        .then(() => rm(archive))
        .catch((error: unknown) => {
          throw signal.aborted ? error : new StepFailed('unpack');
        });
      const starts = await deps.launches(join(folder, inside)).catch(() => false);
      signal.throwIfAborted();
      if (!starts) throw new StepFailed('launch');
      await mkdir(deps.root, { recursive: true, mode: 0o700 });
      await rm(target(), REMOVE);
      await rename(folder, target());
      await removeOlder();
    } finally {
      await rm(work, REMOVE);
    }
  }

  async function removeOlder() {
    const current = `chromium-${deps.revision()}`;
    for (const name of await readdir(deps.root).catch(() => []))
      if (/^chromium-\d+$/.test(name) && name !== current) await rm(join(deps.root, name), REMOVE);
  }

  function begin() {
    const control = new AbortController();
    failure = null;
    progress = { pct: 0 };
    deps.onChange();
    const work = run(control.signal)
      .catch((error: unknown) => {
        if (control.signal.aborted) throw new KodaError('rpc.cancelled');
        failure = error instanceof StepFailed ? error.reason : 'unpack';
        deps.logger.warn('browser.install_failed', { reason: failure });
        throw failed(failure);
      })
      .finally(() => {
        running = null;
        progress = null;
        deps.onChange();
      });
    running = { work, control, waiting: 0 };
    return running;
  }

  /** Waits for the installation. A caller that leaves is free at once, and the last one ends it. */
  async function share(signal?: AbortSignal) {
    const over = () => stopped || (signal?.aborted ?? false);
    while (!over() && running?.control.signal.aborted) await running.work.catch(() => undefined);
    if (over()) throw new KodaError('rpc.cancelled');
    const mine = running ?? begin();
    mine.waiting += 1;
    let leave: () => void = () => undefined;
    const left = new Promise<never>((_resolve, reject) => {
      leave = () => {
        mine.waiting -= 1;
        // The last one waits until the files are gone.
        if (mine.waiting === 0) mine.control.abort();
        else reject(new KodaError('rpc.cancelled'));
      };
    });
    signal?.addEventListener('abort', leave, { once: true });
    try {
      await Promise.race([mine.work, left]);
    } finally {
      signal?.removeEventListener('abort', leave);
    }
  }

  return {
    async ready() {
      const engine = deps.engine();
      if (engine !== 'playwright-chromium') {
        const path = deps.channel(engine);
        if (path === null) throw failed('unavailable');
        return { executablePath: path };
      }
      if (!installed()) {
        if (failure !== null && !running) throw failed(failure);
        await share();
      }
      const path = executable();
      if (path === null) throw failed('unavailable');
      return { executablePath: path };
    },
    async install(signal) {
      if (!installed()) await share(signal);
    },
    status: () => ({
      engineInstalled: installed(),
      installable: available() !== undefined,
      installing: progress,
      installFailed: failure !== null,
      channels: (['chrome', 'msedge'] as const).filter((name) => deps.channel(name) !== null),
    }),
    failure: () => failure,
    async stop() {
      stopped = true;
      const { control, work } = running ?? {};
      control?.abort();
      await work?.catch(() => undefined);
    },
    sweep: () => rm(deps.temporaryRoot, REMOVE),
  };
}
