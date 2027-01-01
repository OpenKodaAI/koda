import { KodaError, createTokenBucket, type Clock } from '../../kernel';

function pause(clock: Clock, ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = clock.setTimer(ms, () => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    });
    function cancel() {
      stop();
      reject(new KodaError('rpc.cancelled'));
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

export function createInternalBudget(clock: Clock) {
  const take = createTokenBucket(clock, { perSecond: 1, burst: 60 });
  return async (serverId: string, accountId: string | null, signal?: AbortSignal) => {
    const id = accountId ? 'account:' + accountId : 'server:' + serverId;
    for (;;) {
      if (signal?.aborted) throw new KodaError('rpc.cancelled');
      const delay = take(id);
      if (delay === null) return;
      await pause(clock, delay, signal);
    }
  };
}
