import { attachPtyHost } from './pty-supervisor';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  MessageChannelMain,
  powerSaveBlocker,
  utilityProcess,
  type MessagePortMain,
  type WebContents,
} from 'electron';
import type { KodaClient } from '@koda/contracts/rpc';
import type { Activity, MainToCoreMessage, MainToCoreMethod } from '@koda/contracts/host-bridge';
import type { CorePortMessage } from '@koda/contracts/desktop-ipc';
import { createBridgeHandlers, type HostApi } from './bridge-handlers';
import type { AnchorKeychain } from './bridge/vault-anchor';
import type { Computer } from './computer';
import { lateComputer } from './computer/handlers';
import { desktopCoreEnvironment } from './child-env';
import { LineRing, writeCrashFile } from './crash-file';
import { realMainClock } from './crash-history';
import type { DeskHandlers } from './desk-handlers';
import type { OsPermissions } from './permissions/permissions';
import { createPowerBlocker } from './power-blocker';
import type { ReleaseHandlers } from './release-handlers';
import type { MainStrings } from './strings';
import {
  Supervisor,
  type ChildEvents,
  type CoreChild,
  type SupervisorState,
  type SupervisorUi,
} from './supervisor';
import { createSystemClient } from './system-client';
import type { Tray } from './tray/tray';

export { BACKOFF_MS } from './crash-history';
export type { SupervisorState };

export interface SupervisorOptions {
  dataDir: string;
  appVersion: string;
  /** `--build-id` for the Core (L01 §3.3); absent in unstamped builds. */
  buildId?: string;
  host: HostApi;
  strings: MainStrings;
  /** Notifications, the badge, idle time and wake timers. */
  desk?: DeskHandlers | undefined;
  tray?: () => Tray | undefined;
  /** Desktop use (L23). Read at each call: it needs the app to be ready, and this object. */
  computer?: () => Computer | undefined;
  permissions?: () => OsPermissions | undefined;
  /** The updater and the crash reports (L29). */
  release?: Partial<ReleaseHandlers>;
  /** A Core has a process now. */
  onCore?: (core: { pid: number; safeMode: boolean }) => void;
  /** Main's own client, for each Core, until the signal. */
  onSystem?: (client: KodaClient, signal: AbortSignal) => void;
  /** The Core ended with the data of the earlier version in place (L29 §5.5). */
  onWentBack?: () => void;
  /** Of a packaged app on macOS (L03 §5.14). The smoke run gives none, so it leaves no item. */
  anchorKeychain?: AnchorKeychain | undefined;
  /** For `--prepare-removal`: one Core, in safe mode so that no work begins (L01 §3.6). */
  once?: true;
  ui: SupervisorUi;
  log: (message: string) => void;
}

/**
 * Runs the Core in a utilityProcess under the L01 §4.1 state machine (`supervisor.ts`) and brokers
 * ports (§5.4). Main never sits on the data path: each window gets its own MessageChannel to the
 * Core, handed again after every restart.
 */
export class CoreSupervisor {
  private readonly machine: Supervisor<MessagePortMain>;
  readonly system: ReturnType<typeof createSystemClient>;

  constructor(private readonly options: SupervisorOptions) {
    this.system = createSystemClient(realMainClock, options.onSystem);
    this.machine = new Supervisor<MessagePortMain>({
      clock: realMainClock,
      spawn: (args, events) => this.spawn(args, events),
      channel() {
        const { port1, port2 } = new MessageChannelMain();
        return { core: port1, client: port2 };
      },
      handleCall: createBridgeHandlers({
        host: options.host,
        clock: realMainClock,
        strings: options.strings,
        desk: options.desk,
        tray: options.tray,
        computer: lateComputer(() => options.computer?.()),
        permissions: options.permissions,
        release: options.release,
        anchorKeychain: options.anchorKeychain,
      }),
      ui: options.ui,
      log: options.log,
      newClientId: () => randomUUID(),
      onActivity: createPowerBlocker(realMainClock, powerSaveBlocker, options.log),
      onGone() {
        options.tray?.()?.coreGone();
        return options.computer?.()?.coreGone();
      },
      onSystemPort: (port) => this.system.setPort(port),
      onCrash: (info) => this.writeCrash(info),
      ...(options.onWentBack ? { onWentBack: options.onWentBack } : {}),
      once: options.once,
    });
  }

  get state(): SupervisorState {
    return this.machine.state;
  }

  get coreEpoch(): number {
    return this.machine.coreEpoch;
  }

  /** The pid of the running Core (tests and diagnostics). */
  get pid(): number | undefined {
    return this.machine.pid;
  }

  get activity(): Activity | undefined {
    return this.machine.activity;
  }

  start(): void {
    this.machine.start();
  }

  restart(): void {
    this.machine.restart();
  }

  /** "Go back": the Core ends and starts once more. */
  relaunch(): Promise<void> {
    return this.machine.relaunch();
  }

  /** A bounded call on the private control channel. */
  callCore(
    method: Exclude<MainToCoreMethod, 'ping'>,
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    return this.machine.callCore(method, params, timeoutMs);
  }

  retry(): void {
    this.machine.retry();
  }

  notify(type: 'suspend' | 'resume' | 'screen.locked' | 'screen.unlocked'): void {
    this.machine.notify({ type });
  }

  /** Presence and clicks (L25 §5.9, §5.10), and the updater (L29 §3); dropped while no Core is serving. */
  report(
    message: Extract<
      MainToCoreMessage,
      {
        type:
          'presence' | 'notify.clicked' | 'update.state' | 'tray.action' | 'os.permissionsChanged';
      }
    >,
  ): void {
    this.machine.notify(message);
  }

  /** Computer use: the port of a driver, a changed screen, a pressed shortcut (L23). */
  computer(
    message: Extract<
      MainToCoreMessage,
      { type: 'computerDriver.port' | 'computer.displaysChanged' | 'shortcut.fired' }
    >,
    port?: MessagePortMain,
  ): void {
    this.machine.notify(message, port ? [port] : undefined);
  }

  networkChanged(online: boolean): void {
    this.machine.notify({ type: 'network.changed', online });
  }

  clientForWindow(id: number): string | undefined {
    return this.machine.clientForWindow(id);
  }

  /** A renderer asked for a port (on every load). Handed now, or when the Core is ready. */
  requestPort(contents: WebContents): void {
    if (!this.watched.has(contents.id)) {
      this.watched.add(contents.id);
      contents.once('destroyed', () => {
        this.watched.delete(contents.id);
        this.machine.forget(contents.id);
      });
    }
    this.machine.requestPort({
      id: contents.id,
      isGone: () => contents.isDestroyed(),
      deliver: (port: MessagePortMain, meta: CorePortMessage) =>
        contents.postMessage(meta.type, meta, [port]),
    });
  }

  /**
   * A window-type client port for main's own test harness (`test-rpc.ts`, test builds only); a
   * fixed negative id never matches a `WebContents`.
   */
  requestHarnessPort(deliver: (port: MessagePortMain) => void): void {
    this.machine.requestPort({ id: -1, isGone: () => false, deliver: (port) => deliver(port) });
  }

  /** The `local-desktop` client without a window of `--prepare-removal` (L01 §3.6). */
  requestWindowlessPort(deliver: (port: MessagePortMain) => void): void {
    const target = { id: -2, windowless: true as const, isGone: () => false };
    this.machine.requestPort({ ...target, deliver: (port) => deliver(port) });
  }

  /** Asks the Core to drain and exit; kills it after the deadline. Never restarts afterwards. */
  stop(reason: 'quit' | 'update' | 'restart' | 'os-shutdown' = 'quit', deadlineMs = 15_000) {
    return this.machine.stop(reason, deadlineMs);
  }

  private readonly watched = new Set<number>();
  /** The stderr lines of the Core that exited last (its log, L01 §2). */
  private exitedLog: LineRing | undefined;

  /** `crash/core-<ts>.json` for a Core that exited without being asked to (L01 §2). */
  private writeCrash(info: { code: number | null; state: SupervisorState }): void {
    try {
      const file = writeCrashFile(join(this.options.dataDir, 'crash'), {
        at: realMainClock.now(),
        exitCode: info.code,
        signal: null,
        state: info.state,
        lines: this.exitedLog?.snapshot() ?? [],
      });
      this.options.log(`core crash recorded in ${file}`);
    } catch {
      this.options.log('core crash file not written');
    }
  }

  private spawn(
    args: { coreEpoch: number; safeMode: boolean },
    events: ChildEvents,
  ): CoreChild<MessagePortMain> {
    const safeMode = args.safeMode || this.options.once === true;
    const argv = [
      '--flavour',
      'desktop',
      '--data-dir',
      this.options.dataDir,
      '--core-epoch',
      String(args.coreEpoch),
      '--app-version',
      this.options.appVersion,
      ...(this.options.buildId ? ['--build-id', this.options.buildId] : []),
      ...(safeMode
        ? ['--safe-mode', '--safe-mode-reason', args.safeMode ? 'crash-loop' : 'user']
        : []),
    ];
    const child = utilityProcess.fork(join(import.meta.dirname, 'core.js'), argv, {
      serviceName: 'Koda Core',
      stdio: 'pipe',
      env: desktopCoreEnvironment(process.env, process.platform),
    });
    child.once('spawn', () => {
      if (!safeMode) attachPtyHost(child);
      if (child.pid !== undefined) this.options.onCore?.({ pid: child.pid, safeMode });
    });
    const ring = new LineRing();
    child.stdout?.on('data', (chunk: Buffer) => process.stdout.write(chunk));
    child.stderr?.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
      ring.push(chunk.toString('utf8'));
    });
    child.on('message', (message: unknown) => events.message(message));
    child.on('exit', (code) => {
      this.exitedLog = ring;
      events.exit(code);
    });
    return {
      get pid() {
        return child.pid;
      },
      post: (message, transfer) => child.postMessage(message, transfer),
      // `kill()` is SIGTERM on POSIX, which a blocked event loop never handles: SIGKILL there.
      kill() {
        const pid = child.pid;
        if (pid === undefined) return;
        try {
          if (process.platform === 'win32') child.kill();
          else process.kill(pid, 'SIGKILL');
        } catch {
          // Already gone: its `exit` event follows.
        }
      },
    };
  }
}
