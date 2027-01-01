import { KodaError } from '../../kernel';
import type { ExternalStart } from '../../runtimes';
import { checked, sameTarget } from './authority';
import type { CliHost, Compacted, Instance } from './host';
import { key } from './host';
import type { Processes } from './process';

export function compaction(host: CliHost, pool: Processes) {
  function supported(s: Instance) {
    if (
      !s.pid ||
      !s.handle ||
      !s.lease?.valid() ||
      s.close ||
      !s.caps.compact ||
      host.ctx.killSwitch.isEngaged()
    )
      return false;
    try {
      return sameTarget(checked(host.deps, s.input), s.target);
    } catch {
      return false;
    }
  }
  function find(sessionId: string) {
    const matching = [...pool.sessions.values()].filter(
      (s) => s.start.sessionId === sessionId && supported(s),
    );
    return matching.length === 1 ? matching[0] : undefined;
  }
  return {
    supports(runtime: string, sessionId?: string) {
      return !!sessionId && find(sessionId)?.target.runtime === runtime;
    },
    compacted(start: ExternalStart, pid: number, event: Compacted) {
      const s = pool.sessions.get(key(start));
      if (!s || s.start !== start || s.pid !== pid || !s.compact) return;
      if (supported(s)) s.compact.done(event);
      else s.compact.abort();
    },
    async compact(sessionId: string, signal: AbortSignal, _focus?: string) {
      const s = find(sessionId);
      if (!s || !s.handle || s.live || s.compact)
        throw new KodaError('context.unsupported_by_runtime');
      if (signal.aborted) throw new KodaError('context.cancelled');
      const handle = s.handle;
      return new Promise<Compacted>((resolve, reject) => {
        const fail = (error: KodaError) => {
          if (!finish()) return;
          reject(error);
          // This protocol has no command identifier. Retire the process before accepting a fresh request.
          if (s.pid !== null && !s.owner.signal.aborted) void pool.dispose(s).catch(() => {});
        };
        const abort = () => fail(new KodaError('context.cancelled'));
        const stop = host.ctx.clock.setTimer(60000, () =>
          fail(new KodaError('runtime.start_timeout')),
        );
        function finish() {
          if (s?.compact?.abort !== abort) return false;
          delete s.compact;
          signal.removeEventListener('abort', abort);
          stop();
          return true;
        }
        signal.addEventListener('abort', abort, { once: true });
        s.compact = {
          abort,
          done(event) {
            if (finish()) resolve(event);
          },
        };
        void s.runtime.compact(handle).then(
          (status) => {
            if (status === 'unsupported') fail(new KodaError('context.unsupported_by_runtime'));
          },
          () => fail(new KodaError('runtime.protocol_error')),
        );
      });
    },
  };
}
