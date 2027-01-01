import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserType, Download } from 'playwright-core';
import type { BrowserEgress, PrivateReach } from '../../egress-proxy';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../../kernel';
import type { ProcessRegistry } from '../../processes';
import type { BrowserEngine, BrowserLease, ComputerActor } from '../ports';
import { browserCrashed, pageFailed } from './errors';
import type { BrowserInstaller } from './install';
import { launchOptions } from './launch-args';
import { navigate, watch, type Watched } from './navigation';
import { openContext, type OpenContext } from './open-context';
import type { BrowserPages, RunPage } from './ports';
import { writeWebrtcPreference } from './preferences';
import { registerBrowser } from './process';
import type { ProfileFolders } from './profile-folder';
import { lockedByBrowser, type ProgramOf } from './profile-lock';
import { createSlots } from './slots';

export interface EngineDeps {
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  platform: NodeJS.Platform;
  /** `<data dir>/browser-downloads`: a folder for each browser, emptied at its end and at boot. */
  downloadsRoot: string;
  folders: ProfileFolders;
  egress: BrowserEgress;
  registry: Pick<ProcessRegistry, 'adopt'>;
  installer: BrowserInstaller;
  /** The environment of L03 §5.5, never that of the Core. A window needs more (R4499). */
  env(headless: boolean): Record<string, string>;
  chromium(): Promise<BrowserType>;
  settings(): { enabled: boolean; headless: boolean; idleMinutes: number };
  /** R4497: asked for each run with a page in the browser. `ended`: the pages of the run. */
  mayReach(
    actor: ComputerActor,
    target: { host: string; address: string; port: number },
    ended: AbortSignal,
  ): PrivateReach | Promise<PrivateReach>;
  /** The name for the title of the window: that of the agent whose own profile it is. */
  windowAgent(profileId: string): string | null;
  /** After a browser ended: the size and the last use of its profile. */
  onProfileUsed(profileId: string): Promise<void>;
  report: Parameters<typeof registerBrowser>[1]['report'];
  programOf: ProgramOf;
  /** Tests only: the sandbox of Chromium needs what a container may not have. */
  chromiumSandbox?: boolean;
  /** `koda-disclaim` of a host with macOS (L23 §5.11). */
  disclaim?: string | undefined;
}

export interface Browser extends BrowserEngine {
  pages: BrowserPages;
  /** A browser ended or a page of a run closed for good, so a run held `computer-busy` may start. */
  onFree(listener: () => void): () => void;
  /** Work on the folder of a profile while no browser has it. */
  withProfile<T>(profileId: string, work: () => Promise<T>): Promise<T>;
  /** Ends the browser of the profile, whoever uses it. For the deletion of its agent. */
  closeProfile(profileId: string): Promise<void>;
  /** Ends every browser. Nothing starts afterwards. */
  shutdown(): Promise<void>;
  /** Removes what a dead Core left. A start and an installation wait for it. */
  sweep(): Promise<void>;
}

/** The person waits for a stop at most this long (L23 §5.7). */
const CLOSE_ALL_MS = 1_000;
const REMOVE = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;

export function createBrowserEngine(deps: EngineDeps): Browser {
  const free = new Set<() => void>();
  const leases = new Map<
    string,
    { actor: ComputerActor; context: OpenContext; lease: BrowserLease; ends: AbortController }
  >();
  let stopped = false;
  let swept: Promise<void> = Promise.resolve();
  const slots = createSlots({
    clock: deps.clock,
    idleMs: () => deps.settings().idleMinutes * 60_000,
    onFree: () => {
      for (const listener of free) listener();
    },
  });

  async function start(profileId: string): Promise<OpenContext> {
    await swept;
    const { executablePath } = await deps.installer.ready();
    const id = deps.ids.ulid();
    const profileDir = await deps.folders.prepare(profileId);
    if (await lockedByBrowser(profileDir, deps.programOf))
      throw new KodaError('browser.profile_locked');
    await writeWebrtcPreference(profileDir);
    const downloadsPath = join(deps.downloadsRoot, id);
    await mkdir(downloadsPath, { recursive: true, mode: 0o700 });
    const { logger, clock } = deps;
    const { headless } = deps.settings();
    try {
      return await openContext({
        id,
        profileId,
        chromium: await deps.chromium(),
        egress: deps.egress,
        allowPrivate: async (target) => {
          const runs = slots.find(id)?.pages.runs() ?? [];
          const held = runs.flatMap((runId) => leases.get(runId) ?? []);
          const answers = await Promise.all(
            held.map(({ actor, ends }) => deps.mayReach(actor, target, ends.signal)),
          );
          // Nothing tells whose page asks, so the address has to mean the same for each of them.
          const [first = false, ...others] = answers;
          const port = (answer: PrivateReach) =>
            typeof answer === 'object' ? answer.port : answer;
          return others.every((other) => port(other) === port(first)) && first;
        },
        profileDir,
        optionsFor: (listener) =>
          launchOptions({
            executablePath,
            headless,
            listener,
            downloadsPath,
            agentName: deps.windowAgent(profileId),
            env: deps.env(headless),
            disclaim: deps.disclaim,
            ...(deps.chromiumSandbox === undefined ? {} : { sandbox: deps.chromiumSandbox }),
          }),
        register: (context) =>
          registerBrowser(context.browser(), {
            registry: deps.registry,
            executablePath,
            platform: deps.platform,
            report: deps.report,
            logger,
          }),
        async cleanUp() {
          await rm(downloadsPath, REMOVE).catch(() => undefined);
          await deps.onProfileUsed(profileId).catch(() => undefined);
        },
        clock,
        logger,
      });
    } catch (error) {
      if (error instanceof KodaError) throw error;
      // The text of the library holds every argument, the port and the folder.
      const text = error instanceof Error ? error.message : '';
      logger.warn('browser.launch_failed', { profileId });
      throw /ProcessSingleton|profile (?:is|appears to be) (?:already )?in use/i.test(text)
        ? new KodaError('browser.profile_locked')
        : pageFailed('launch');
    }
  }

  function forgetAll(): void {
    for (const { ends } of leases.values()) ends.abort();
    leases.clear();
  }

  function leaseOf(actor: ComputerActor, context: OpenContext): BrowserLease {
    const { runId } = actor;
    const lease: BrowserLease = {
      contextId: context.id,
      profileId: context.profileId,
      headless: context.headless,
      async release() {
        if (leases.get(runId)?.lease !== lease) return;
        leases.get(runId)?.ends.abort();
        leases.delete(runId);
        await context.pages.drop(runId);
        for (const listener of free) listener();
      },
    };
    return lease;
  }

  /** The page of a run, with its browser. A page that is gone after a crash says so once. */
  function at(runId: string, pageId: string): Watched & { context: OpenContext } {
    const held = leases.get(runId);
    if (!held) throw new KodaError('computer.ended');
    const { context } = held;
    const state = context.pages.find(runId, pageId);
    if (!context.alive()) throw browserCrashed();
    if (!state) throw pageFailed('aborted');
    return {
      context,
      state,
      clock: deps.clock,
      onLost: (listener) => context.onLost(listener),
      ended: () => !context.alive() || leases.get(runId) !== held || state.page.isClosed(),
    };
  }

  async function act<T>(
    runId: string,
    pageId: string,
    work: (page: Watched) => Promise<T>,
  ): Promise<T> {
    const page = at(runId, pageId);
    const done = slots.begin(page.context.id);
    try {
      return await work(page);
    } finally {
      done();
    }
  }

  const pages: BrowserPages = {
    headless: (runId) => leases.get(runId)?.context.headless ?? true,
    list: (runId) => leases.get(runId)?.context.pages.list(runId) ?? [],
    active: (runId) => leases.get(runId)?.context.pages.active(runId),
    activate: (runId, pageId) => leases.get(runId)?.context.pages.activate(runId, pageId),
    async open(runId): Promise<RunPage> {
      const held = leases.get(runId);
      if (!held) throw new KodaError('computer.ended');
      if (!held.context.alive()) throw browserCrashed();
      const done = slots.begin(held.context.id);
      try {
        return await held.context.pages.open(runId);
      } catch (error) {
        if (error instanceof KodaError) throw error;
        throw held.context.alive() ? pageFailed('unknown') : browserCrashed();
      } finally {
        done();
      }
    },
    close: (runId, pageId) => act(runId, pageId, ({ state }) => state.page.close()),
    navigate: (runId, pageId, url, options) =>
      act(runId, pageId, (page) => navigate(page, url, options)),
    during: (runId, pageId, action) => act(runId, pageId, (page) => watch(page, action)),
    blocked: (runId, pageId) =>
      leases.get(runId)?.context.pages.find(runId, pageId)?.blocked() ?? null,
    cdp: (runId, pageId) => at(runId, pageId).state.cdp(),
    takeDownload: (runId, pageId, begin, options) =>
      act(runId, pageId, (page) => {
        const { signal } = options;
        const ends: (() => void)[] = [];
        const wait = new Promise<Download>((resolve, reject) => {
          const fail = () => reject(new KodaError('browser.download_failed'));
          if (signal.aborted) return fail();
          ends.push(
            page.state.waitForDownload(async (download) => {
              if (options.accept && !(await options.accept(download))) return false;
              resolve(download);
              return true;
            }),
          );
          ends.push(deps.clock.setTimer(options.timeoutMs, fail));
          signal.addEventListener('abort', fail, { once: true });
          ends.push(() => signal.removeEventListener('abort', fail));
        });
        // The page can have ended before anyone waits for it.
        wait.catch(() => undefined);
        return watch(page, async (target) => {
          const [download] = await Promise.all([wait, begin(target)]);
          return download;
        }).finally(() => {
          for (const end of ends) end();
        });
      }),
  };

  return {
    pages,
    async acquire({ actor, profileId, signal }) {
      if (stopped || !deps.settings().enabled) throw new KodaError('computer.disabled');
      if (signal.aborted) throw pageFailed('aborted');
      const held = leases.get(actor.runId);
      if (held?.context.alive() && held.context.profileId === profileId) return held.lease;
      await held?.lease.release();
      let lease: BrowserLease | undefined;
      await slots.take(
        profileId,
        () => start(profileId),
        (context) => {
          if (signal.aborted || stopped) return;
          lease = leaseOf(actor, context);
          leases.set(actor.runId, { actor, context, lease, ends: new AbortController() });
          context.pages.add(actor.runId);
        },
      );
      if (signal.aborted) throw pageFailed('aborted');
      if (!lease) throw new KodaError('computer.disabled');
      return lease;
    },
    setInUse: (contextId, sessionId, inUse) => slots.hold(contextId, sessionId, inUse),
    contextsOf: (profileId) => slots.of(profileId),
    async closeAll(filter) {
      const runId = filter?.runId;
      if (runId === undefined) forgetAll();
      const work = runId === undefined ? slots.closeAll() : leases.get(runId)?.lease.release();
      let cancel: () => void = () => undefined;
      const limit = new Promise<void>((resolve) => {
        cancel = deps.clock.setTimer(CLOSE_ALL_MS, resolve);
      });
      await Promise.race([work, limit]);
      cancel();
    },
    status: () => deps.installer.status(),
    async install(signal) {
      if (stopped) throw new KodaError('computer.disabled');
      await swept;
      await deps.installer.install(signal);
    },
    onFree(listener) {
      free.add(listener);
      return () => free.delete(listener);
    },
    withProfile: (profileId, work) => slots.reserve(profileId, work),
    closeProfile: (profileId) => slots.closeProfile(profileId),
    async shutdown() {
      stopped = true;
      forgetAll();
      await Promise.all([slots.closeAll(), deps.installer.stop()]);
      free.clear();
    },
    sweep() {
      swept = Promise.all([
        rm(deps.downloadsRoot, REMOVE),
        deps.folders.sweep(),
        deps.installer.sweep(),
      ]).then(
        () => undefined,
        () => deps.logger.warn('browser.sweep_failed'),
      );
      return swept;
    },
  };
}
