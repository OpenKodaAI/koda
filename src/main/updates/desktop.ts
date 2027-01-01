import { app, shell } from 'electron';
import { KodaError } from '@koda/contracts/errors';
import { isActive, type Activity } from '@koda/contracts/host-bridge';
import type { UpdateState } from '@koda/contracts/views/release';
import { repository } from '../../../package.json';
import { ownAppImage } from '../app-image';
import type { MainClock } from '../crash-history';
import { manifestOf } from '../crash/electron';
import type { Workspace } from '../follow-settings';
import type { ReleaseHandlers } from '../release-handlers';
import type { MainStrings } from '../strings';
import { rolloutBucket } from './bucket';
import { updatable } from './build';
import { goBackDialogs } from './dialogs';
import { desktopInstaller, openUrl } from './electron';
import { openMemory } from './memory';
import { repositoryPage } from './names';
import { GoBack, type Recovery } from './recovery';
import { Updates } from './updates';

/** The answer goes to the Core before main ends it. */
const AFTER_ANSWER_MS = 200;
const OK = { ok: true } as const;

type Handlers = Pick<ReleaseHandlers, Extract<keyof ReleaseHandlers, `update.${string}`>>;

interface DesktopUpdatesDeps {
  dataDir: string;
  clock: MainClock;
  strings: MainStrings;
  activity(): Promise<Activity | undefined>;
  tell(state: UpdateState): void;
  /** Ends the app through the quit gate and installs (L01 §5.5). */
  leaveToInstall(): void;
  relaunchCore(): void;
  quit(): void;
  log(message: string): void;
}

/** The updater of the desktop app, as `index.ts` uses it. */
export function desktopUpdates(deps: DesktopUpdatesDeps) {
  const { dataDir, clock, log } = deps;
  const manifest = manifestOf();
  const page = repositoryPage(repository.url);
  const appVersion = app.getVersion();
  const build = updatable({ manifest, env: process.env, execPath: process.execPath });

  const made = (async () => {
    const memory = await openMemory({
      ...{ dataDir, appVersion, log },
      build: manifest ?? { channel: 'stable', buildDate: new Date(0).toISOString() },
    });
    await app.whenReady();
    const updates = new Updates({
      ...{ clock, build, page, appVersion, memory, log, open: openUrl, random: Math.random },
      bucket: build ? await rolloutBucket(dataDir, Math.random, log) : 0,
      installer: build && (await desktopInstaller(build, page, clock, log)),
      tell: deps.tell,
    });
    const goBack = new GoBack({
      ...{ dataDir, appVersion, memory, log, quit: deps.quit, now: () => clock.now() },
      ...goBackDialogs(
        deps.strings,
        page,
        ownAppImage(process.env, process.execPath) !== undefined,
      ),
      restartCore: deps.relaunchCore,
    });
    updates.start();
    return { updates, goBack };
  })();
  made.catch(() => log('the updater did not start'));

  const later = (run: () => void) => void clock.setTimer(AFTER_ANSWER_MS, run);
  const handlers: Handlers = {
    'update.check': async ({ installAnyway }) => (await made).updates.check(installAnyway),
    'update.download': async () => (await made).updates.download(),
    async 'update.install'({ force }) {
      const { updates } = await made;
      updates.install(() => undefined);
      const activity = await deps.activity();
      // The Core asked, so it answers. When it does not, nobody knows what would be stopped.
      if (!force && (!activity || isActive(activity)))
        throw new KodaError('app.runs_active', {
          ...(activity ? { params: { count: activity.runningRuns } } : {}),
        });
      later(deps.leaveToInstall);
      return OK;
    },
    async 'update.openDownloadPage'() {
      await shell.openExternal((await made).updates.offeredPage());
      return OK;
    },
    async 'update.recovery'() {
      const found = (await made).goBack.recovery();
      if (!found) return { recovery: null };
      const { version, previousVersion, updatedAt, backupBytes } = found;
      return { recovery: { version, previousVersion, updatedAt, backupBytes } };
    },
    async 'update.goBack'({ version }) {
      await (await made).goBack.request(version);
      later(deps.relaunchCore);
      return OK;
    },
  };

  return {
    handlers,
    /** A Core serves. It gets the state, and the end of a request to go back. */
    async coreReady() {
      const { updates, goBack } = await made;
      deps.tell(updates.view());
      await goBack.coreReady();
    },
    async configure(workspace: Workspace) {
      const auto: unknown = workspace['updates.auto'];
      const channel: unknown = workspace['updates.channel'];
      if (typeof auto !== 'boolean' || (channel !== 'stable' && channel !== 'beta')) return;
      (await made).updates.configure({ auto, channel });
    },
    wentBack: async () => (await made).goBack.wentBack(),
    /** For the window of a Core that does not start (L01 §6). */
    recovery: async (leaving?: string): Promise<Recovery | undefined> =>
      (await made).goBack.recovery(leaving),
    /** `false`: the person said no, or it could not be written. */
    async goBack(version: string, leaving?: string): Promise<boolean> {
      try {
        await (await made).goBack.request(version, leaving);
        return true;
      } catch {
        return false;
      }
    },
    /** What is ready goes in at the end of Koda, when no agent works. `false`: nothing to do. */
    async beforeQuit(): Promise<boolean> {
      const { updates } = await made;
      const activity = await deps.activity();
      if (!updates.installsOnQuit(activity !== undefined && isActive(activity))) return false;
      return updates.prepareInstall();
    },
    prepareInstall: async () => (await made).updates.prepareInstall(),
    launch: async (restart: boolean) => (await made).updates.launch(restart),
    stop: async () => (await made).updates.stop(),
  };
}
export type DesktopUpdates = ReturnType<typeof desktopUpdates>;
