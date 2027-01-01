import type { HostMetrics } from '@koda/contracts/views/hosts';
import type { MockHandler } from '../handlers/types';
import { fail, str } from '../kernel';
import { StreamQueue } from '../simulator/stream-queue';
import { metricsOf } from './view';

const EVERY_MS = 5_000;

/** `hosts.metrics`: one sample now, and one every few seconds until the host is gone. */
export const metrics: MockHandler = (input, ctx) => {
  const host = ctx.state.hosts.get(str(input, 'id'));
  if (host.link.state !== 'online') fail('host.offline');
  const streamId = typeof input.streamId === 'string' ? input.streamId : undefined;
  async function* frames() {
    const own = ctx.feed.openJournal(ctx.clientId, streamId, ctx.signal);
    const queue = new StreamQueue<true>(ctx.kernel.timers, own.signal);
    let cursor = 0;
    let timer: unknown;
    try {
      while (!own.signal.aborted) {
        const now: HostMetrics | undefined = metricsOf(host, ctx.kernel);
        if (!now) {
          yield { type: 'end', reason: 'completed' } as const;
          return;
        }
        cursor += 1;
        yield { type: 'items', items: [now], cursor } as const;
        timer = ctx.kernel.timers.setTimeout(() => queue.push(true), EVERY_MS);
        if ((await queue.next(0)) === undefined) return;
      }
    } finally {
      ctx.kernel.timers.clearTimeout(timer);
      own.close();
    }
  }
  return frames();
};
