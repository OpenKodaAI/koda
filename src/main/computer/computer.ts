import type { Display } from '@koda/contracts/computer-bridge';
import type { MainToCoreMessage } from '@koda/contracts/host-bridge';
import { KodaError } from '@koda/contracts/errors';
import type { MainClock } from '../crash-history';
import { createBrowserList } from './browsers';
import { createCapture, type ScreenSource } from './capture';
import { Drivers, type DriversDeps } from './drivers';
import type { ComputerHandlers } from './handlers';
import { createHotkeys, type ShortcutSystem } from './hotkeys';
import type { WindowFacts } from './own-windows';
import { createPanel, type PanelDeps } from './panel';
import { createPermissions, type PermissionSystem } from './permissions';
import { createSelfTest } from './self-test';
import { createSign, type SignDeps } from './sign';
import { createStopPath, type StoppedBy } from './stop';

/** The ids of L26 §5.4 that main acts on by itself. */
export const STOP_SHORTCUT = 'stop-computer-use';
export const KILL_SWITCH_SHORTCUT = 'kill-switch';

export interface ComputerDeps<P> {
  clock: MainClock;
  fork: DriversDeps<P>['fork'];
  channel: DriversDeps<P>['channel'];
  /** Null while no Core serves. */
  toCore(
    message: Extract<
      MainToCoreMessage,
      { type: 'computerDriver.port' | 'computer.displaysChanged' | 'shortcut.fired' }
    >,
    port?: P,
  ): void;
  /** `computer.stopped`. */
  tellCore(by: StoppedBy, limitMs: number): Promise<unknown>;
  shortcuts: ShortcutSystem;
  windows(): WindowFacts;
  displays(): Display[];
  screens: ScreenSource;
  sign: Pick<SignDeps, 'open' | 'displayBox' | 'text' | 'passesClicks'>;
  shownKeys(accelerator: string): string;
  panel: Pick<PanelDeps, 'open' | 'workArea' | 'pointer' | 'connect'>;
  mark(displayId: string): Promise<() => void>;
  permissions: PermissionSystem;
  killBrowser(pid: number, pgid: number | null): void;
  log(message: string): void;
}

export interface Computer {
  handlers: ComputerHandlers;
  /** The indicator, the shortcuts and the tray end computer use here (L23 §5.7). */
  stop(by: StoppedBy): Promise<void>;
  /** The Core exited. Resolves when nothing is pressed any more; undefined when nothing was. */
  coreGone(): Promise<void> | undefined;
  windowsChanged(): void;
  displaysChanged(): void;
}

const OK = { ok: true } as const;

/** Everything main does for computer use (L23), free of Electron. */
export function createComputer<P>(deps: ComputerDeps<P>): Computer {
  const drivers = new Drivers<P>({
    ...deps,
    toCore: (message, port) => deps.toCore(message, port),
  });
  const browsers = createBrowserList(deps.killBrowser);
  const permissions = createPermissions(deps.permissions);
  const capture = createCapture(deps.screens, deps.clock);

  const hotkeys = createHotkeys(deps.shortcuts, (id) => {
    if (id === STOP_SHORTCUT) void path.stop('hotkey');
    else {
      // First what main can do itself, then the Core for the rest (R4453).
      if (id === KILL_SWITCH_SHORTCUT) void path.stop('kill-switch');
      deps.toCore({ type: 'shortcut.fired', id });
    }
  });
  const sign = createSign({
    ...deps.sign,
    stopKeys: () => {
      const accelerator = hotkeys.acceleratorOf(STOP_SHORTCUT);
      return accelerator === undefined ? undefined : deps.shownKeys(accelerator);
    },
    onStop: () => void path.stop('indicator'),
    onLost: () => {
      deps.log('the sign of computer use went away; stopping');
      void path.stop('indicator');
    },
  });
  const panel = createPanel({ ...deps.panel, agentName: () => sign.session()?.agentName ?? '' });
  const path = createStopPath({
    stopDriver: () => drivers.stop(),
    driving: () => drivers.active,
    closeWindows() {
      sign.stop();
      panel.close();
    },
    sessionLive: () => sign.session() !== undefined,
    tellCore: deps.tellCore,
    killBrowsers: () => browsers.killAll(),
    log: deps.log,
  });
  const selfTest = createSelfTest({
    primary: () => deps.displays().find(({ primary }) => primary),
    capture,
    mark: deps.mark,
    input: () => drivers.selfTest(),
  });

  const handlers: ComputerHandlers = {
    async 'os.globalShortcut.register'(params) {
      const ok = hotkeys.register(params);
      if (ok && params.id === STOP_SHORTCUT) sign.keysChanged();
      return { ok };
    },
    async 'os.globalShortcut.unregister'(params) {
      hotkeys.unregister(params);
      if (params.id === STOP_SHORTCUT) sign.keysChanged();
      return OK;
    },
    'computer.displays': async () => ({ displays: deps.displays() }),
    'computer.capture': ({ displayId, size }) => capture(displayId, size),
    async 'computer.startDriver'() {
      // Nobody controls the screen without the sign that says so.
      if (!sign.session()) throw new KodaError('computer.ended');
      return { driverEpoch: await drivers.start() };
    },
    async 'computer.indicator.show'(params) {
      await sign.show(params);
      panel.follow(params);
      return OK;
    },
    async 'computer.indicator.update'(params) {
      sign.update(params);
      return OK;
    },
    async 'computer.indicator.hide'({ sessionId }) {
      if (sign.hide(sessionId)) {
        panel.close();
        await drivers.retire();
      }
      return OK;
    },
    async 'computer.browserProcess'(params) {
      browsers.report(params);
      return OK;
    },
    async 'computer.approvalPanel.show'(params) {
      // The panel belongs to the session that has the sign.
      if (sign.session()?.sessionId === params.sessionId) await panel.show(params);
      return OK;
    },
    async 'computer.approvalPanel.update'({ approvalIds }) {
      panel.update(approvalIds);
      return OK;
    },
    async 'computer.approvalPanel.hide'({ sessionId }) {
      panel.hide(sessionId);
      return OK;
    },
    'computer.selfTest': ({ kind }) => selfTest(kind),
    'computer.wasInjected': async ({ at }) => ({ injected: await drivers.wasInjected(at) }),
    'computer.permissions': async () => permissions.read(),
    'computer.requestPermission': ({ kind }) => permissions.request(kind),
  };

  return {
    handlers,
    stop: (by) => path.stop(by),
    coreGone() {
      const released = path.coreGone();
      // The next Core registers what its settings say.
      hotkeys.clear();
      browsers.forget();
      return released;
    },
    windowsChanged: () => drivers.windowsChanged(),
    displaysChanged() {
      drivers.windowsChanged();
      const session = sign.session();
      if (!session) return;
      panel.follow(session);
      deps.toCore({ type: 'computer.displaysChanged' });
    },
  };
}
