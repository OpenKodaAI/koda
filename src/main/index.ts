import { MAIN_TO_CORE_CALLS } from '@koda/contracts/host-bridge';
import { join } from 'node:path';
import { repository } from '../../package.json';
import { app, BrowserWindow, ipcMain, net, powerMonitor } from 'electron';
import { handleDrop } from './drop-grants';
import {
  CORE_PORT_REQUEST_CHANNEL,
  QUIT_REQUEST_CHANNEL,
  GRANT_DROPPED_FILES_CHANNEL,
  WINDOW_LOOK_CHANNEL,
} from '@koda/contracts/desktop-ipc';
import { AnswerBarrier } from './answer-flush';
import { createBackground, type Background } from './background';
import { ownKeychain } from './bridge/own-keychain';
import { CoreSupervisor } from './core-supervisor';
import { createDesktopComputer, isSurface, type Computer } from './computer';
import { createDesk } from './desk';
import { desktopCrashReports, startCrashpad } from './crash/electron';
import { crashSetting } from './crash/settings';
import { realMainClock } from './crash-history';
import { askLeaveWithoutAnswers, askOpenAgain, askQuit, supervisorUi } from './dialogs';
import { electronHost } from './electron-host';
import { followSettings } from './follow-settings';
import { createLeave } from './leave';
import { serveLocalFrames } from './local-frames';
import { loginItem, startsHidden } from './login-item/electron';
import type { FrameAccess } from './frame-access';
import { hardenSessions } from './hardening';
import { APP_ORIGIN, applyDevCsp, registerAppScheme, serveImages, serveRenderer } from './protocol';
import { removalFlags } from './prepare-removal';
import { runRemoval } from './removal-app';
import {
  holdOsShutdown,
  readQuitActivity,
  requestQuitDecision,
  type QuitTrigger,
} from './quit-gate';
import { claimSingleInstance, registerChatProtocol } from './single-instance';
import { runSmoke, smokeFlags } from './smoke';
import { mainStrings, type MainStrings } from './strings';
import { exposeTestRpc } from './test-rpc';
import { refuseBare, startedBare } from './no-sandbox';
import { createOnlineWatch } from './online-watch';
import { createDesktopPermissions, type OsPermissions } from './permissions';
import { traySurface } from './tray/electron';
import { createTray, type Tray } from './tray/tray';
import { desktopUpdates } from './updates/desktop';
import { repositoryPage } from './updates/names';
import { createMainWindow, navigateChat } from './window';
import { applyLook } from './window-frame';
import { recoverWindow } from './window-recovery';

const devServerUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
const override = app.isPackaged ? undefined : process.env['KODA_DATA_DIR'];
/** Asking Electron for this folder makes it, and a smoke run leaves nothing in the home folder. */
const dataDirOf = () => override || app.getPath('userData');
const BUILD_ID = /^[A-Za-z0-9._+-]{1,128}$/;

let frames: FrameAccess | undefined;
let watchWindow: ((window: BrowserWindow) => void) | undefined;
let background: Background | undefined;
let quitting = false;
const answers = new AnswerBarrier(
  (signal) => askLeaveWithoutAnswers(mainStrings(app.getLocale()), signal),
  () => quitting,
);
const removal = removalFlags(process.argv);
const smoke = smokeFlags(process.argv);
const bare = startedBare(process.argv);
const startDesktop =
  bare || smoke || removal
    ? undefined
    : claimSingleInstance(
        (route) => {
          const window = createMainWindow(devServerUrl, route, frames);
          answers.watch(window);
          watchWindow?.(window);
          background?.left();
          return window;
        },
        (window, route) => navigateChat(window, devServerUrl, route),
      );

if (bare) {
  const page = `${repositoryPage(repository.url)}/blob/main/docs/linux-sandbox.md`;
  void refuseBare(() => mainStrings(app.getLocale()), page);
} else if (smoke) {
  void runSmoke(smoke).catch((error: unknown) => {
    process.stderr.write(`smoke: ${error instanceof Error ? error.message : String(error)}\n`);
    app.exit(1);
  });
} else if (removal) {
  const print = (line: string) => void process.stdout.write(`${line}\n`);
  void runRemoval(dataDirOf(), removal, print).then((code) => app.exit(code));
} else if (!startDesktop) {
  // `quit` would first let Electron come up beside the Koda that runs.
  app.exit(0);
} else {
  const dataDir = dataDirOf();
  // Blink may issue a DNS hint before a document's mutation observer can remove it.
  app.commandLine.appendSwitch('blink-settings', 'dnsPrefetchingEnabled=false');
  registerAppScheme();
  const log = (message: string) => console.warn(`[main] ${message}`);
  startCrashpad(dataDir);
  const reports = desktopCrashReports(dataDir, log);
  // Replaced by the OS locale once the app is ready; `live` always reads the current table.
  let strings = mainStrings('en');
  const live: MainStrings = {
    get locale() {
      return strings.locale;
    },
    t: (key, params) => strings.t(key, params),
  };
  const buildId = process.env['KODA_BUILD_ID'];

  const updates = desktopUpdates({
    ...{ dataDir, clock: realMainClock, strings: live, log },
    activity: () => readQuitActivity(supervisor),
    tell: (state) => supervisor.report({ type: 'update.state', update: state }),
    leaveToInstall: () => void drainAndQuit('update', 15_000),
    relaunchCore: () => void supervisor.relaunch(),
    quit: () => void drainAndQuit('quit', 15_000),
  });

  const drainAndQuit = createLeave({
    clock: realMainClock,
    flushAnswers: (urgent) => answers.flushAll(urgent),
    stopCore: (reason, deadlineMs) => supervisor.stop(reason, deadlineMs),
    stopReports: () => reports.stop(),
    updates,
    quit() {
      quitting = true;
      app.quit();
    },
    leaving: () => void (quitting = true),
    startAgain() {
      quitting = true;
      try {
        // It starts the app at its new place by itself.
        if (moving && app.moveToApplicationsFolder()) return;
      } catch {
        log('Koda could not be moved to the Applications folder');
      }
      app.relaunch();
    },
  });
  /** To the Applications folder, where macOS keeps a permission (`docs/spec/16-permissions.md` §4). */
  let moving = false;

  // L25 §5.9–§5.12 and L18 §5.4: what the Core shows, counts and schedules on this computer.
  const desk = createDesk({
    strings: live,
    open: startDesktop.show,
    post: (message) => supervisor.report(message),
  });
  watchWindow = (window) => {
    desk.watch(window);
    recoverWindow(window, {
      clock: realMainClock,
      ask: () => askOpenAgain(live),
      quit: () => void gate('quit'),
      log,
    });
  };
  const alone = createBackground({ dataDir, show: desk.show, log });
  background = alone;

  let tray: Tray | undefined;
  let computer: Computer | undefined;
  let permissions: OsPermissions | undefined;
  /** The windows of the app. The sign and the panel of computer use keep nothing open. */
  const appWindows = () => BrowserWindow.getAllWindows().filter((window) => !isSurface(window));

  const host = electronHost();
  const supervisor: CoreSupervisor = new CoreSupervisor({
    dataDir,
    appVersion: app.getVersion(),
    ...(buildId && BUILD_ID.test(buildId) ? { buildId } : {}),
    host,
    strings: live,
    desk: desk.handlers,
    anchorKeychain: ownKeychain(),
    tray: () => tray,
    computer: () => computer,
    permissions: () => permissions,
    release: { 'crash.uploadStatus': reports.status, ...updates.handlers },
    onCore: reports.coreStarted,
    onSystem(client, gone) {
      void updates.coreReady().catch(() => log('the updater did not hear of the Core'));
      void followSettings(client, realMainClock, gone, (workspace) => {
        const crash = crashSetting(workspace);
        if (crash) void reports.configure(crash);
        void updates.configure(workspace).catch(() => undefined);
      });
    },
    onWentBack: () => void updates.wentBack().catch(() => supervisor.restart()),
    ui: supervisorUi(live, {
      dataDir,
      restart: () => supervisor.restart(),
      retry: () => supervisor.retry(),
      quit: () => void drainAndQuit('quit', 15_000),
      recovery: updates.recovery,
      goBack: updates.goBack,
    }),
    log,
  });

  /** The quit gate of L01 §5.5. */
  async function gate(trigger: QuitTrigger): Promise<void> {
    if (drainAndQuit.running && trigger !== 'os-shutdown') return;
    // "Updating your data…" ends too, and nobody closed the app with it.
    if (trigger === 'last-window-closed' && alone.active) return;
    const decision = await requestQuitDecision(trigger, process.platform, supervisor, () =>
      supervisor.system.confirmClose(),
    );
    if (trigger === 'last-window-closed' && appWindows().length > 0) return;
    switch (decision.kind) {
      case 'drain':
        await drainAndQuit(decision.reason, decision.deadlineMs);
        return;
      case 'ask': {
        const answer = await askQuit(live);
        if (answer === 'stop') await drainAndQuit('quit', 15_000);
        // Keep running in background: windows close, the Core keeps working.
        if (answer === 'keep-running' && (await answers.flushAll(false))) {
          alone.chosen();
          for (const w of appWindows()) w.destroy();
        }
        return;
      }
      case 'stay-alive':
        await alone.stayed();
        return;
      case 'stay-in-dock':
        return;
    }
  }

  /** The same question as at a quit, then the same end, and Koda starts again. */
  async function startAgain(move: boolean): Promise<void> {
    const ask = () => Promise.resolve(true);
    const decision = await requestQuitDecision('quit', process.platform, supervisor, ask);
    if (decision.kind === 'ask' && (await askQuit(live)) !== 'stop') return;
    moving = move;
    await drainAndQuit('restart', 15_000);
  }

  const origin = devServerUrl ? new URL(devServerUrl).origin : APP_ORIGIN;
  function trusted(event: Electron.IpcMainEvent) {
    const { sender, senderFrame } = event;
    const window = sender.isDestroyed() ? null : BrowserWindow.fromWebContents(sender);
    return (
      !!window &&
      // The guide for the permissions has the same origin, and it never gets a port.
      !isSurface(window) &&
      senderFrame === sender.mainFrame &&
      senderFrame.url.startsWith(origin + '/')
    );
  }
  ipcMain.on(CORE_PORT_REQUEST_CHANNEL, (event) => {
    if (trusted(event)) supervisor.requestPort(event.sender);
  });
  ipcMain.on(GRANT_DROPPED_FILES_CHANNEL, (event, paths: unknown) => {
    const client = () => (trusted(event) ? supervisor.clientForWindow(event.sender.id) : undefined);
    void handleDrop(event, paths, client, (params) =>
      supervisor.callCore('paths.grant', params, MAIN_TO_CORE_CALLS['paths.grant'].timeoutMs),
    ).catch(() => {});
  });
  ipcMain.on(WINDOW_LOOK_CHANNEL, (event, look: unknown) => {
    const window = trusted(event) ? BrowserWindow.fromWebContents(event.sender) : null;
    if (window) applyLook(window, look);
  });
  // Only one of our windows may ask; the request goes through the same gate as Cmd+Q.
  ipcMain.on(QUIT_REQUEST_CHANNEL, (event) => {
    if (trusted(event)) void gate('quit');
  });

  const network = createOnlineWatch({
    clock: realMainClock,
    online: () => net.isOnline(),
    visible: () => appWindows().some((w) => w.isVisible() && !w.isMinimized()),
    post: (online) => supervisor.networkChanged(online),
  });

  void app.whenReady().then(async () => {
    strings = mainStrings(app.getLocale());
    frames = await serveLocalFrames(dataDir, supervisor, devServerUrl);
    hardenSessions(devServerUrl, frames);
    if (devServerUrl) applyDevCsp(devServerUrl);
    else serveRenderer(join(import.meta.dirname, '../renderer'));
    // L03 §5.8: remote images only through the Core's guarded fetch.
    serveImages((params) =>
      supervisor.callCore(
        'media.fetchImage',
        params,
        MAIN_TO_CORE_CALLS['media.fetchImage'].timeoutMs,
      ),
    );
    if (!__KODA_TEST_HOOKS__) registerChatProtocol();
    permissions = createDesktopPermissions({
      strings: live,
      microphone: host.microphone,
      rendererDir: join(import.meta.dirname, '../renderer'),
      devServerUrl,
      changed: () => supervisor.report({ type: 'os.permissionsChanged' }),
      focusKoda: startDesktop.show,
      restart: (move) => void startAgain(move),
      log,
    });
    computer = createDesktopComputer({
      strings: live,
      toCore: (message, port) => supervisor.computer(message, port),
      tellCore: (by, limitMs) => supervisor.callCore('computer.stopped', { by }, limitMs),
      requestPort: (contents) => supervisor.requestPort(contents),
      requestPermission: (kind) =>
        permissions?.requestForComputer(kind) ??
        Promise.resolve({ openedSettings: false, relaunchRequired: false }),
      log,
    });
    tray = createTray({
      surface: traySurface(() => startDesktop.show()),
      strings: live,
      actions: {
        open: startDesktop.show,
        pause() {
          // First what main can do itself, then the Core for the rest (R4453).
          void computer?.stop('kill-switch');
          supervisor.report({ type: 'tray.action', action: 'engage-kill-switch' });
        },
        quit: () => void gate('quit'),
      },
    });
    const hidden = startsHidden(process.argv);
    if (hidden) alone.chosen();
    supervisor.start();
    startDesktop({ hidden });
    try {
      loginItem().settle();
    } catch {
      log('the login item could not be checked');
    }
    network.check();
    powerMonitor.on('suspend', () => supervisor.notify('suspend'));
    powerMonitor.on('resume', () => {
      supervisor.notify('resume');
      network.check();
    });
    powerMonitor.on('lock-screen', () => supervisor.notify('screen.locked'));
    powerMonitor.on('unlock-screen', () => supervisor.notify('screen.unlocked'));
    // OS shutdown: no dialog, a 5 s drain (L01 §5.5).
    powerMonitor.on('shutdown', (...args: unknown[]) => holdOsShutdown(args[0], gate));
  });

  // Windows logoff/shutdown arrives per window.
  app.on('browser-window-created', (_event, window) => {
    window.on('session-end', () => void gate('os-shutdown'));
    window.on('show', network.check);
    window.on('restore', network.check);
    window.on('closed', () => {
      // `window-all-closed` does not come while the sign or the panel is open.
      if (!isSurface(window) && appWindows().length === 0 && BrowserWindow.getAllWindows().length)
        void gate('last-window-closed');
    });
  });
  app.on('window-all-closed', () => void gate('last-window-closed'));

  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    void gate('quit');
  });

  // Exposed for the Electron smoke test (`electronApp.evaluate`), never to the renderer.
  (globalThis as { kodaSupervisor?: CoreSupervisor }).kodaSupervisor = supervisor;
  // Test builds only: the desktop half that no screen of a test reaches by itself.
  if (__KODA_TEST_HOOKS__)
    Object.defineProperties(globalThis, {
      kodaComputer: { get: () => computer },
      kodaTray: { get: () => tray },
    });
  exposeTestRpc(
    (deliver) => supervisor.requestHarnessPort(deliver),
    __KODA_TEST_HOOKS__,
    () => supervisor.coreEpoch,
  );
}
