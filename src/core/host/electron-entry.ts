import { createDesktopPtyBridge, type PtyPort } from '../api/pty';
/**
 * Core entry inside an Electron `utilityProcess` (L01 §3.1, §3.6). Boots the Core with the
 * bridge-backed ports, and hands every `parentPort` message to the host channel
 * (`bridge-channel.ts`), which owns the protocol. Never imports `electron`: `parentPort` is typed
 * structurally. Shutdown is explicit because a utility process does not exit when its event loop
 * drains (ADR 0002).
 */
import {
  bridgeKeyWrapper,
  createDesktopHost,
  createPortServer,
  openCoreWithRestore,
  type SupportedMessagePort,
} from '../api';
import { EXIT_CODES, WentBack, asKodaError, exitCodeFor, realClock } from '../kernel';
import { createHostChannel, SELF_DRAIN_DEADLINE_MS } from './bridge-channel';
import { productionPorts } from './runtime';

interface ParentMessageEvent {
  data: unknown;
  ports: SupportedMessagePort[];
}

interface ParentPort {
  on(event: 'message', listener: (event: ParentMessageEvent) => void): void;
  postMessage(message: unknown): void;
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;
if (!parentPort) {
  process.stderr.write('electron-entry must run in an Electron utilityProcess\n');
  process.exit(EXIT_CODES.usage);
}

const started = realClock.now();
const pty = createDesktopPtyBridge(realClock);
const desktop = createDesktopHost({ clock: realClock });
const channel = createHostChannel({
  desktop: desktop.inbox,
  ptyPort: (epoch, port) => pty.attach(epoch, port as PtyPort),
  clock: realClock,
  post: (message) => parentPort?.postMessage(message),
  exit: (code) => process.exit(code),
});
parentPort.on('message', (event) => channel.handle(event.data, event.ports));

async function start() {
  try {
    const { config, ports } = productionPorts(process.argv.slice(2));
    const core = await openCoreWithRestore(config, {
      ...ports,
      pty,
      desktop,
      hostBridge: channel.bridge,
      keyWrapper: bridgeKeyWrapper(channel.bridge),
      host: channel.host,
      bootProgress: (progress) => channel.bootProgress(progress),
    });
    // It only looks on: the process still ends as it would, and main starts another one.
    process.on('uncaughtExceptionMonitor', (error) => core.crashed(error));
    channel.ready(core, createPortServer(core), realClock.now() - started);
    process.on('SIGTERM', () => void channel.stop('signal', SELF_DRAIN_DEADLINE_MS));
    process.on('SIGINT', () => void channel.stop('signal', SELF_DRAIN_DEADLINE_MS));
  } catch (error) {
    const koda = asKodaError(error);
    // The exit code says it all, and `fatal` would show a failure.
    if (koda instanceof WentBack) return process.exit(EXIT_CODES.wentBack);
    process.stderr.write(`core boot failed: ${koda.code} ${koda.detail ?? ''}\n`);
    channel.fatal(koda, exitCodeFor(koda));
  }
}

void start();
