import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  utilityProcess,
  MessageChannelMain,
  type UtilityProcess,
} from 'electron';
import { selectBaseEnvironment } from '@koda/contracts/security/child-env';
import { crashHandler } from './child-env';
import {
  BACKOFF_RESET_AFTER_MS,
  CrashHistory,
  realMainClock,
  type MainClock,
} from './crash-history';

export function supervisePty(
  clock: MainClock,
  start: (generation: number, failed: () => void) => () => void,
) {
  const history = new CrashHistory(clock);
  let epoch = 0,
    stopped = false;
  let stopChild: (() => void) | undefined, cancel: (() => void) | undefined;
  function launch() {
    if (stopped) return;
    const generation = ++epoch;
    function failed() {
      if (stopped || generation !== epoch) return;
      cancel?.();
      stopChild = undefined;
      cancel = clock.setTimer(history.crash(), launch);
    }
    try {
      stopChild = start(generation, failed);
      cancel = clock.setTimer(BACKOFF_RESET_AFTER_MS, () => history.resetBackoff());
    } catch {
      failed();
    }
  }
  launch();
  return () => {
    stopped = true;
    cancel?.();
    stopChild?.();
  };
}
export function attachPtyHost(core: UtilityProcess) {
  const env = selectBaseEnvironment(process.env, process.platform, crashHandler(process.platform));
  for (const name of Object.keys(env)) if (/proxy$/i.test(name)) delete env[name];
  const stop = supervisePty(realMainClock, (ptyEpoch, failed) => {
    const child = utilityProcess.fork(join(import.meta.dirname, 'pty-host.js'), [], {
      serviceName: 'Koda PTY',
      stdio: 'ignore',
      env,
    });
    const windows = new Set<NodeJS.EventEmitter>();
    const events = ['show', 'hide', 'minimize', 'restore'] as const;
    function report() {
      child.postMessage({
        op: 'visible',
        visible: BrowserWindow.getAllWindows().some((w) => w.isVisible() && !w.isMinimized()),
      });
    }
    function unwatch(win: NodeJS.EventEmitter) {
      windows.delete(win);
      for (const event of events) win.off(event, report);
      win.off('closed', onClosed);
    }
    function onClosed(this: NodeJS.EventEmitter) {
      unwatch(this);
      report();
    }
    function watch(win: BrowserWindow) {
      if (windows.has(win)) return;
      windows.add(win);
      const emitter: NodeJS.EventEmitter = win;
      for (const event of events) emitter.on(event, report);
      emitter.once('closed', onClosed);
      report();
    }
    const created = (_event: unknown, win: BrowserWindow) => watch(win);
    child.once('exit', () => {
      app.off('browser-window-created', created);
      for (const win of windows) unwatch(win);
      failed();
    });
    child.once('spawn', () => {
      const { port1, port2 } = new MessageChannelMain();
      try {
        child.postMessage({ type: 'attach' }, [port1]);
        core.postMessage({ type: 'ptyHost.port', ptyEpoch }, [port2]);
        app.on('browser-window-created', created);
        for (const win of BrowserWindow.getAllWindows()) watch(win);
        report();
      } catch {
        port1.close();
        port2.close();
        child.kill();
      }
    });
    return () => {
      child.kill();
    };
  });
  core.once('exit', stop);
}
