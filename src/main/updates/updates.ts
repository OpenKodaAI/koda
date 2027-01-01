import { KodaError } from '@koda/contracts/errors';
import type { UpdateState } from '@koda/contracts/views/release';
import type { MainClock } from '../crash-history';
import type { UpdatableBuild } from './build';
import { CHECK_MS, fetchFeed } from './check';
import { STALE_AFTER_MS, type Feed } from './feed';
import { Downloads } from './downloads';
import type { Open } from './fetch';
import { next, type Offer, type Phase, type UpdateEvent } from './machine';
import type { UpdateMemory } from './memory';
import { releasePage, type Channel } from './names';
import type { Installer } from './ports';
import { compareVersions } from './version';
import { viewOf } from './view';

/** L29 §5.5. The spread keeps the installations from asking all in the same minute. */
export const FIRST_CHECK_MS = 30_000;
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1_000;
export const CHECK_SPREAD_MS = 10 * 60 * 1_000;

export interface UpdateSettings {
  auto: boolean;
  channel: Channel;
}
export interface UpdatesDeps {
  clock: MainClock;
  random(): number;
  /** Undefined for a build of a developer: such a build never asks. */
  build: UpdatableBuild | undefined;
  /** The page of the repository. No address comes from a feed (L29 §7). */
  page: string;
  appVersion: string;
  open: Open;
  memory: UpdateMemory;
  bucket: number;
  /** In install mode. */
  installer?: Installer | undefined;
  /** The state after each change. */
  tell(state: UpdateState): void;
  log(message: string): void;
}

/** Until the Core has told the settings: look for a version, and fetch nothing (R5456). */
const UNKNOWN: UpdateSettings = { auto: false, channel: 'stable' };

/** The updater of main (L29 §4.1, §5.5): when it asks, what it takes and what happens to it. */
export class Updates {
  private phase: Phase;
  private stale = false;
  private settings: UpdateSettings | undefined;
  private checking: Promise<void> | undefined;
  private readonly downloads: Downloads | undefined;
  private asking: AbortController | undefined;
  private installing = false;
  private ended = false;
  private cancelTimer: (() => void) | undefined;
  private told = '';

  constructor(private readonly deps: UpdatesDeps) {
    this.phase = deps.build ? { at: 'idle' } : { at: 'off' };
    if (deps.installer)
      this.downloads = new Downloads(deps.installer, deps.clock, deps.log, (event) =>
        this.apply(event),
      );
  }

  start(): void {
    if (this.deps.build) this.checkIn(FIRST_CHECK_MS);
  }

  /** What the person set (L26). Another channel makes the offer of the first one void. */
  configure(settings: UpdateSettings): void {
    const before = this.settings;
    this.settings = settings;
    if (!this.deps.build || this.installing) return;
    if ((before ?? UNKNOWN).channel !== settings.channel) {
      const known = before !== undefined || this.phase.at !== 'idle';
      const fetched = this.ready !== undefined;
      this.leaveChecks();
      void this.downloads?.stop();
      if (fetched) this.downloads?.discard();
      this.apply({ type: 'reset' });
      if (known) void this.check().catch(() => undefined);
    } else if (settings.auto && this.phase.at === 'available' && this.deps.installer) {
      void this.download().catch(() => undefined);
    }
  }

  view(): UpdateState {
    return viewOf(this.phase, { ...this.deps, stale: this.stale });
  }

  /** Two at once are one. It throws what went wrong, and the state says it too. */
  async check(installAnyway = false): Promise<UpdateState> {
    if (!this.deps.build) throw new KodaError('update.off');
    if (this.checking) {
      const running = this.checking;
      if (!installAnyway) {
        await running;
        return this.view();
      }
      await running.catch(() => undefined);
    }
    if (this.downloads?.running || this.installing) return this.view();
    const run = this.ask(this.deps.build, installAnyway).finally(() => {
      if (this.checking === run) this.checking = undefined;
    });
    this.checking = run;
    await run;
    return this.view();
  }

  private async ask(build: UpdatableBuild, installAnyway: boolean): Promise<void> {
    const { deps } = this;
    const { clock } = deps;
    const stop = new AbortController();
    this.asking = stop;
    const cancel = clock.setTimer(CHECK_MS, () => stop.abort());
    this.apply({ type: 'check' });
    const { channel } = this.settings ?? UNKNOWN;
    try {
      const feed = await fetchFeed(deps, build, deps.page, channel, stop.signal);
      if (this.asking !== stop) return;
      this.stale = feed !== undefined && clock.now() - feed.feedSeq * 1_000 > STALE_AFTER_MS;
      const offer = feed && (await this.offerOf(feed, installAnyway));
      if (this.asking !== stop) return;
      if (!offer) return this.apply({ type: 'none', now: clock.now() });
      const auto = this.settings?.auto === true || installAnyway;
      const download = auto && deps.installer !== undefined;
      const before = this.phase.at === 'checking' ? this.phase.kept : undefined;
      if (before && before.offer.version !== offer.version) this.downloads?.discard();
      this.apply({ type: 'found', offer, download });
      if (this.phase.at === 'downloading') this.downloads?.start(offer);
    } catch (error) {
      if (this.asking !== stop) return;
      const known = error instanceof KodaError ? error : new KodaError('core.internal');
      this.apply({ type: 'failed', code: known.code });
      throw known;
    } finally {
      cancel();
      if (this.asking === stop) this.asking = undefined;
    }
  }

  /** What of the feed this installation may have. */
  private async offerOf(feed: Feed, installAnyway: boolean): Promise<Offer | undefined> {
    const { memory, appVersion, bucket } = this.deps;
    const { version, file } = feed;
    if (compareVersions(version, appVersion) <= 0) return undefined;
    const ready = this.phase.at === 'checking' ? this.phase.kept?.offer.version : undefined;
    if (ready && compareVersions(version, ready) < 0) return undefined;
    if (bucket >= feed.stagingPercentage) return undefined;
    const left = memory.rolledBackFrom;
    if (left) {
      const newer = compareVersions(version, left);
      if (newer === 0 && !installAnyway) return undefined;
      // Whoever cannot write it is asked again after the next start, and nothing else happens.
      if (newer >= 0) await memory.setRolledBack(undefined).catch(() => undefined);
    }
    return { version, file };
  }

  /** Answers when the download began. */
  download(): Promise<UpdateState> {
    const { build, installer } = this.deps;
    if (!build) return Promise.reject(new KodaError('update.off'));
    if (!installer) return Promise.reject(new KodaError('update.wrong_mode'));
    if (this.phase.at === 'available') {
      const { offer } = this.phase;
      this.apply({ type: 'download' });
      this.downloads?.start(offer);
    } else if (this.phase.at !== 'downloading') {
      return Promise.reject(new KodaError('update.not_available'));
    }
    return Promise.resolve(this.view());
  }

  /** The version that would go in now. */
  private get ready(): Offer | undefined {
    if (this.phase.at === 'ready') return this.phase.offer;
    return this.phase.at === 'checking' ? this.phase.kept?.offer : undefined;
  }

  /** Refuses what cannot be installed now. `leave` then ends the app through `prepareInstall`. */
  install(leave: () => void): void {
    const { build, installer } = this.deps;
    if (!build) throw new KodaError('update.off');
    if (!installer) throw new KodaError('update.wrong_mode');
    if (!this.ready) throw new KodaError('update.not_ready');
    if (!this.installing) leave();
  }

  /** L01 §5.5: what is ready goes in when Koda ends, unless agents worked or the person said no. */
  installsOnQuit(active: boolean): boolean {
    const wanted = this.settings?.auto === true && this.deps.installer?.onQuit === true;
    return wanted && !active && this.ready !== undefined;
  }

  /** The part that can fail. `false`: it failed, and the state says so. */
  async prepareInstall(): Promise<boolean> {
    const offer = this.ready;
    const { installer, log } = this.deps;
    if (!offer || !installer || this.installing) return false;
    this.installing = true;
    this.asking?.abort();
    this.asking = undefined;
    if (this.phase.at === 'checking' && this.phase.kept) this.phase = this.phase.kept;
    try {
      await installer.prepare(offer);
      return true;
    } catch (error) {
      const code = error instanceof KodaError ? error.code : 'update.install_failed';
      log(`update not installed: ${code}`);
      this.installing = false;
      this.phase = { at: 'error', code };
      this.publish();
      return false;
    }
  }

  launch(restart: boolean): void {
    this.deps.installer?.launch(restart);
  }

  /** Where a person gets the offered version by hand. */
  offeredPage(): string {
    const { phase } = this;
    const offer = phase.at === 'available' ? phase.offer : this.ready;
    if (!offer) throw new KodaError('update.not_available');
    return releasePage(this.deps.page, offer.version);
  }

  /** Koda ends. A download that is not whole is thrown away (L29 §4.1). */
  async stop(): Promise<void> {
    this.ended = true;
    this.cancelTimer?.();
    this.leaveChecks();
    await this.downloads?.stop();
  }

  private leaveChecks(): void {
    this.asking?.abort();
    this.asking = undefined;
    this.checking = undefined;
  }

  private checkIn(ms: number): void {
    if (this.ended) return;
    this.cancelTimer = this.deps.clock.setTimer(ms, () => {
      void this.check()
        .catch(() => undefined)
        .finally(() =>
          this.checkIn(CHECK_EVERY_MS + Math.floor(this.deps.random() * CHECK_SPREAD_MS)),
        );
    });
  }

  private apply(event: UpdateEvent): void {
    this.phase = next(this.phase, event);
    this.publish();
  }

  private publish(): void {
    const state = this.view();
    const text = JSON.stringify(state);
    if (text === this.told) return;
    this.told = text;
    this.deps.tell(state);
  }
}
