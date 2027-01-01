/**
 * `koda-core serve` (L01 §5.13): runs a headless Core until a signal. With `--dev-attach` it
 * serves the RPC contract to the `dev:web` browser over loopback WebSocket (`dev-attach.ts`);
 * with `--socket` it is the Core of a host and listens for its desktop (L24b §5.13). SIGINT/SIGTERM run the drain of
 * §5.5 with a 15 s deadline.
 */
import { dirname } from 'node:path';
import {
  createWsServer,
  listenForDesktop,
  onStopFile,
  openCoreWithRestore,
  type Core,
  type CorePorts,
  type LinkListener,
} from '../api';
import {
  EXIT_CODES,
  KodaError,
  dataDirLayout,
  type CoreConfig,
  type ServeOptions,
} from '../kernel';
import { checkDevAttach, startDevAttach, type DevAttachServer } from './dev-attach';

export const SIGNAL_DRAIN_DEADLINE_MS = 15_000;

export interface Serving {
  readonly core: Core;
  readonly devAttach: DevAttachServer | undefined;
  /** Drains and closes; resolves with the exit code. */
  stop(): Promise<number>;
  /** The Core ended without a signal: idle for long, or its desktop asked for it. */
  readonly ended: Promise<number>;
}

/**
 * Checks the dev-attach rules, opens the Core and starts listening. Throws `core.invalid_config`
 * (exit 2) when dev attach is refused, or the Core's boot error.
 */
export async function startServe(
  config: CoreConfig,
  serve: ServeOptions,
  ports: CorePorts,
): Promise<Serving> {
  if (serve.devAttach) {
    const check = checkDevAttach(serve, config.dataDir);
    if (!check.ok) {
      throw new KodaError('core.invalid_config', { detail: `dev-attach: ${check.reason}` });
    }
    if (check.warning) ports.logger.warn('dev attach on a data dir without the dev marker');
  }
  const core = await openCoreWithRestore(config, ports);
  let devAttach: DevAttachServer | undefined;
  let link: LinkListener | undefined;
  try {
    const { hostSide } = core;
    if (serve.link && hostSide)
      link = await listenForDesktop(serve.link, {
        accept: (socket) => hostSide.accept(socket),
        logger: ports.logger,
      });
    if (serve.devAttach) {
      const ws = createWsServer(core, 'dev-attach');
      devAttach = await startDevAttach({
        attach: (socket, context) => ws.attach(socket, context),
        layout: dataDirLayout(config.dataDir),
        serve,
        clock: ports.clock,
        logger: ports.logger,
      });
    }
  } catch (error) {
    core.close();
    throw error;
  }
  core.markReady();

  let stopping: Promise<number> | undefined;
  let unwatch = (): void => undefined;
  const serving: Serving = {
    core,
    devAttach,
    ended: new Promise((resolve) => {
      core.hostSide?.onExit((drain) => resolve(end(drain ? SIGNAL_DRAIN_DEADLINE_MS : 0)));
      if (serve.link && ports.runtime.platform === 'win32')
        unwatch = onStopFile(dirname(serve.link.socket), ports.clock, () =>
          resolve(end(SIGNAL_DRAIN_DEADLINE_MS)),
        );
    }),
    stop: () => end(SIGNAL_DRAIN_DEADLINE_MS),
  };
  function end(deadlineMs: number): Promise<number> {
    unwatch();
    stopping ??= (async () => {
      try {
        await devAttach?.close();
        await core.drain('signal', deadlineMs);
        return EXIT_CODES.clean;
      } catch (error) {
        ports.logger.error('shutdown failed', { error });
        return EXIT_CODES.internal;
      } finally {
        link?.close();
      }
    })();
    return stopping;
  }
  return serving;
}
