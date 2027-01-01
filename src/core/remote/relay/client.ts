import { KodaError, type CancelTimer, type Clock, type Logger } from '../../kernel';
import { RELAY_CLOSE } from 'koda-relay/protocol';
import type { RelayFront, RelayWebhooks } from '../ports';
import { dialRelay, type ConnectTls } from './dial';
import { roomIdOf, roomOrigin } from './room';
import { createSession, type Session } from './session';

/** Keeps the Core at its relay (L24 §4.1, §5.8, §6). It goes on trying until somebody stops it. */

const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 60_000;
/** A connection that ends before this counts as another failure. */
const GOOD_MS = 60_000;

export interface RelayClientDeps {
  clock: Clock;
  logger: Logger;
  /** Between 0 and 1. */
  jitter(): number;
  connect: ConnectTls;
  webhooks?: RelayWebhooks | undefined;
}

/** 1 s, 2 s, 4 s … 60 s, each 20 % shorter or longer, so that many Cores do not come together. */
export const relayWait = (failures: number, jitter: number): number =>
  Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** Math.min(failures - 1, 10)) * (0.8 + jitter * 0.4);

export function createRelayClient(deps: RelayClientDeps): RelayFront {
  const { clock } = deps;
  let run: { stop(): void; nudge(): void } | undefined;

  function begin(options: Parameters<RelayFront['start']>[0]): Promise<{ origin: string }> {
    const roomId = roomIdOf(options.roomKey);
    const origin = roomOrigin(options.url, roomId);
    const stopped = new AbortController();
    let session: Session | undefined;
    let failures = 0;
    let goodAt: number | undefined;
    let cancel: CancelTimer | undefined;
    let first: { resolve(): void; reject(error: KodaError): void } | undefined;

    function failed(error: KodaError): void {
      session = undefined;
      if (stopped.signal.aborted) return;
      if (first) return first.reject(error);
      failures = goodAt !== undefined && clock.now() - goodAt >= GOOD_MS ? 1 : failures + 1;
      goodAt = undefined;
      options.changed('error', error);
      cancel = clock.setTimer(relayWait(failures, deps.jitter()), () => void attempt());
    }
    async function attempt(): Promise<void> {
      cancel?.();
      cancel = undefined;
      options.changed('connecting');
      try {
        const ws = await dialRelay(options.url, deps, stopped.signal);
        if (stopped.signal.aborted || ws.readyState !== ws.OPEN) {
          ws.terminate();
          throw new KodaError('remote.relay_unreachable');
        }
        session = createSession(ws, {
          clock,
          logger: deps.logger,
          roomKey: options.roomKey,
          roomId,
          origin,
          webhooks: deps.webhooks,
          accept: options.accept,
          attached() {
            goodAt = clock.now();
            first?.resolve();
            first = undefined;
            options.changed('attached');
          },
          ended: (code) =>
            failed(
              new KodaError(
                code === RELAY_CLOSE.room ? 'remote.room_not_allowed' : 'remote.relay_unreachable',
              ),
            ),
        });
      } catch (error) {
        failed(error instanceof KodaError ? error : new KodaError('remote.relay_unreachable'));
      }
    }
    run = {
      stop() {
        cancel?.();
        stopped.abort();
        session?.close();
        first?.reject(new KodaError('remote.relay_unreachable'));
      },
      nudge() {
        // It waits for its next turn, and the reason to wait may be gone.
        if (cancel) {
          failures = 0;
          void attempt();
        } else session?.nudge();
      },
    };
    const result = options.patient
      ? Promise.resolve({ origin })
      : new Promise<{ origin: string }>((resolve, reject) => {
          first = { resolve: () => resolve({ origin }), reject };
        });
    void attempt();
    return result;
  }

  function stop(): void {
    run?.stop();
    run = undefined;
  }
  return {
    async start(options) {
      stop();
      try {
        return await begin(options);
      } catch (error) {
        stop();
        throw error;
      }
    },
    nudge: () => run?.nudge(),
    stop: () => Promise.resolve(stop()),
  };
}
