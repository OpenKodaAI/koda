/**
 * The Core side of the main ⇄ Core control channel (L01 §3.6), independent of Electron so it can
 * be tested with a fake channel. The utility-process entry feeds every `parentPort` message to
 * `handle` and gives it a `post` and an `exit`.
 *
 * - Core → main calls go through `bridge` (correlation ids, 10 s timeout, `host-bridge.ts`).
 * - main → Core: `attachClient`/`detachClient` serve client ports; `prepareShutdown` drains with
 *   main's deadline and exits 0; `suspend`/`resume` move the lifecycle and emit `power.*`;
 *   `screen.*`/`network.changed` are re-emitted on the bus; `ping` is answered with a pong;
 *   `shortcut.fired`/`tray.action` go to the Core's module that owns them (the kill switch).
 * - main gone (L01 §7 "Main crash"): no message from main for `MISSED_PONGS_LIMIT` ping intervals
 *   after `ready` (not counting time suspended) means `parentPort` is closed, because a utility
 *   process has no close event; the Core drains with a 5 s deadline and exits.
 */
import {
  CoreToMainMessageSchema,
  MISSED_PONGS_LIMIT,
  MainToCoreMessageSchema,
  PING_INTERVAL_MS,
  type CoreToMainMessage,
  type MainToCoreMessage,
} from '@koda/contracts/host-bridge';
import {
  createBridgeClient,
  type BootProgress,
  type BridgeClient,
  type Core,
  type CoreHost,
  type CoreStopReason,
  type DesktopInbox,
  type DriverPort,
  type EventLoopMonitor,
  type SupportedMessagePort,
} from '../api';
import { answerControlCall } from './control-calls';
import { EXIT_CODES, KodaError, asKodaError, toIso, type CancelTimer, type Clock } from '../kernel';

/** L01 §7: main crashed → drain with a 5 s deadline. */
export const PARENT_GONE_DEADLINE_MS = 5_000;
/** L01 §3.6: `activity` is pushed on every change, debounced. */
export const ACTIVITY_DEBOUNCE_MS = 250;
/** Deadline of a drain the Core starts itself (`system.leaveSafeMode`), as for a quit (§5.5). */
export const SELF_DRAIN_DEADLINE_MS = 15_000;
/**
 * After the drain, the Core waits this long before `process.exit` so what the drain queued on the
 * ports (`end { reason: 'shutdown' }` frames, the `system.leaveSafeMode` reply) is posted first.
 */
export const EXIT_FLUSH_MS = 100;

export interface PortServer {
  attach(
    port: SupportedMessagePort,
    context: { principal: 'local-desktop' | 'system'; clientId: string },
  ): void;
  detach(clientId: string): void;
}

export interface HostChannelDeps {
  ptyPort?(generation: number, port: SupportedMessagePort): void;
  /** L23 §5.4: the port of a started driver, and a changed screen. */
  desktop?: DesktopInbox;
  clock: Clock;
  /** `parentPort.postMessage`. */
  post(message: CoreToMainMessage): void;
  /** `process.exit`; called once. */
  exit(code: number): void;
  eventLoop?: EventLoopMonitor;
}

export interface HostChannel {
  readonly bridge: BridgeClient;
  /** `CorePorts.bootProgress`. */
  bootProgress(progress: BootProgress): void;
  /** `CorePorts.host`. */
  readonly host: CoreHost;
  /** Boot finished: serve clients, send `ready` and the first `activity`, start step 12. */
  ready(core: Core, server: PortServer, bootMs: number): void;
  /** Boot failed: send `fatal` and exit with the error's code. */
  fatal(error: unknown, exitCode: number): void;
  /** Every `parentPort` message. */
  handle(data: unknown, ports: readonly SupportedMessagePort[]): void;
  /** A signal or main gone: drain with `deadlineMs`, then exit 0. */
  stop(reason: CoreStopReason, deadlineMs: number, exitCode?: number): Promise<void>;
}

export function createHostChannel(deps: HostChannelDeps): HostChannel {
  const send = (message: CoreToMainMessage): void => {
    deps.post(CoreToMainMessageSchema.parse(message));
  };
  const bridge = createBridgeClient({ clock: deps.clock, post: send });
  let core: Core | undefined;
  let server: PortServer | undefined;
  let stopping: Promise<void> | undefined;
  let exited = false;
  let cancelWatchdog: CancelTimer | undefined;
  let lastActivity = '';
  let activityTimer: CancelTimer | undefined;
  let offActivity: (() => void) | undefined;

  /** The quit gate's input (L01 §5.5): the run counts after a change, when they moved. */
  const pushActivity = (opened: Core): void => {
    activityTimer = undefined;
    if (exited || stopping) return;
    try {
      const activity = opened.activity();
      const key = JSON.stringify(activity);
      if (key === lastActivity) return;
      lastActivity = key;
      send({ type: 'activity', activity });
    } catch (error) {
      opened.ports.logger.warn('activity not sent', { error });
    }
  };

  const exit = (code: number): void => {
    if (exited) return;
    exited = true;
    cancelWatchdog?.();
    deps.exit(code);
  };

  const armWatchdog = (): void => {
    cancelWatchdog?.();
    cancelWatchdog = deps.clock.setTimer(PING_INTERVAL_MS * MISSED_PONGS_LIMIT, () => {
      cancelWatchdog = undefined;
      core?.ports.logger.warn('main is silent; draining');
      void stop('parent-closed', PARENT_GONE_DEADLINE_MS);
    });
  };

  /**
   * Any message from main re-arms the watchdog; while the Core is suspended (OS sleep, §5.6) it is
   * off, so the silence of a sleeping machine is not taken for main gone on wake. `resume` re-arms.
   */
  const watchMain = (): void => {
    if (!core || stopping) return;
    if (core.lifecycle.state === 'suspended') {
      cancelWatchdog?.();
      cancelWatchdog = undefined;
    } else {
      armWatchdog();
    }
  };

  const stop = (
    reason: CoreStopReason,
    deadlineMs: number,
    exitCode: number = EXIT_CODES.clean,
  ) => {
    if (stopping) return stopping;
    cancelWatchdog?.();
    activityTimer?.();
    offActivity?.();
    bridge.failAll(new KodaError('core.shutting_down'));
    const opened = core;
    stopping = (async () => {
      let code = exitCode;
      if (opened) {
        try {
          await opened.drain(reason, deadlineMs);
        } catch (error) {
          opened.ports.logger.error('drain failed', { error });
          code = EXIT_CODES.internal;
        }
        // A bounded yield to the event loop: replies and stream ends still in flight go out.
        await new Promise<void>((resolve) => deps.clock.setTimer(EXIT_FLUSH_MS, resolve));
      }
      exit(code);
    })();
    return stopping;
  };

  const emit = (name: 'power.suspended' | 'power.resumed' | 'screen.locked' | 'screen.unlocked') =>
    core?.bus.emit(name, { at: toIso(deps.clock.now()) });

  const dispatch = (message: MainToCoreMessage, ports: readonly SupportedMessagePort[]): void => {
    const opened = core;
    switch (message.type) {
      case 'ptyHost.port':
        if (ports.length === 1 && ports[0]) deps.ptyPort?.(message.ptyEpoch, ports[0]);
        return;
      case 'computerDriver.port':
        if (ports.length === 1 && ports[0])
          deps.desktop?.driverPort(message.driverEpoch, ports[0] as DriverPort);
        return;
      case 'computer.displaysChanged':
        deps.desktop?.displaysChanged();
        return;
      case 'reply':
        bridge.handleReply(message);
        return;
      case 'call':
        void answerControlCall(message, opened, deps.eventLoop, send);
        return;
      case 'prepareShutdown':
        opened?.ports.logger.info('shutdown requested', { reason: message.reason });
        void stop(message.reason, message.deadlineMs);
        return;
      default:
        break;
    }
    if (!opened || !server) return;
    switch (message.type) {
      case 'attachClient': {
        const port = ports[0];
        if (!port) {
          opened.ports.logger.warn('attachClient without a port', { clientId: message.clientId });
          return;
        }
        if (message.windowId === null) opened.hostMessage(message);
        server.attach(port, { principal: message.principal, clientId: message.clientId });
        opened.ports.logger.info('client attached', { clientId: message.clientId });
        return;
      }
      case 'detachClient':
        server.detach(message.clientId);
        opened.ports.logger.info('client detached', { clientId: message.clientId });
        return;
      case 'suspend':
        if (opened.lifecycle.suspend()) emit('power.suspended');
        return;
      case 'resume':
        if (opened.lifecycle.resume()) emit('power.resumed');
        return;
      case 'screen.locked':
      case 'screen.unlocked':
        emit(message.type);
        return;
      case 'network.changed':
        opened.bus.emit('network.changed', { online: message.online });
        return;
      case 'shortcut.fired':
      case 'tray.action':
      case 'presence':
      case 'notify.clicked':
      case 'update.state':
      case 'os.permissionsChanged':
        // L09 §5.16: the kill switch from the global shortcut or the tray, vault locked or not.
        // L25 §5.9, §5.10: what is on screen, and a notification the user opened.
        // L29 §3: what the updater of main does.
        // L26 §5.14: a permission of the system was given or refused.
        if (!opened.hostMessage(message)) {
          opened.ports.logger.debug('host message not handled', { type: message.type });
        }
        return;
    }
  };

  const host: CoreHost = {
    restartNormally() {
      void stop('restart', SELF_DRAIN_DEADLINE_MS, EXIT_CODES.restartNormally);
    },
  };

  return {
    bridge,
    host,
    bootProgress(progress) {
      send({ type: 'boot.progress', ...progress });
    },
    ready(opened, portServer, bootMs) {
      core = opened;
      server = portServer;
      send({
        type: 'ready',
        coreEpoch: opened.config.coreEpoch,
        bootMs: Math.max(0, bootMs),
        safeMode: opened.config.safeMode,
      });
      opened.markReady();
      pushActivity(opened);
      // Every committed change can move a run; the counts are read at most every 250 ms.
      offActivity = opened.bus.on('feed.appended', () => {
        activityTimer ??= deps.clock.setTimer(ACTIVITY_DEBOUNCE_MS, () => pushActivity(opened));
      });
      armWatchdog();
    },
    fatal(error, exitCode) {
      const koda = asKodaError(error);
      try {
        send({ type: 'fatal', error: koda.toJSON() });
      } finally {
        exit(exitCode);
      }
    },
    handle(data, ports) {
      if (exited) return;
      const parsed = MainToCoreMessageSchema.safeParse(data);
      if (parsed.success) dispatch(parsed.data, ports);
      else core?.ports.logger.warn('ignored malformed host-bridge message');
      watchMain();
    },
    stop,
  };
}
