import { AsyncIteratorClass } from '@orpc/contract';
import { STREAM_LIMITS } from '@koda/contracts/rpc/common';
import { Waker, toIso, type Clock } from '../kernel';
import { progressOf, type PairingProgress } from './pairing-rows';
import type { Pairing } from './pairing';

type Frame =
  | { type: 'items'; items: PairingProgress[]; cursor: number }
  | { type: 'heartbeat'; at: string }
  | { type: 'end'; reason: 'completed' };

/** `remote.pairing.result`: one item now, one for each change, and the end after the last state. */
export function pairingStream(
  clock: Clock,
  watch: ReturnType<Pairing['watch']>,
  caller: AbortSignal | undefined,
) {
  const own = new AbortController();
  const signal = caller ? AbortSignal.any([own.signal, caller]) : own.signal;
  async function* frames(): AsyncGenerator<Frame> {
    const waker = new Waker<'changed'>(clock);
    const stop = watch.listen(waker);
    let cursor = 0;
    let told: string | undefined;
    try {
      while (!signal.aborted) {
        const row = watch.read();
        if (row.state !== told) {
          told = row.state;
          cursor += 1;
          yield { type: 'items', items: [progressOf(row)], cursor };
        } else if (watch.final(row)) {
          yield { type: 'end', reason: 'completed' };
          return;
        } else if ((await waker.wait(STREAM_LIMITS.heartbeatMs, signal)) === 'timeout') {
          yield { type: 'heartbeat', at: toIso(clock.now()) };
        }
      }
    } finally {
      stop();
    }
  }
  const it = frames();
  return new AsyncIteratorClass<Frame>(
    () => it.next(),
    async () => {
      own.abort();
      await it.return(undefined);
    },
  );
}
