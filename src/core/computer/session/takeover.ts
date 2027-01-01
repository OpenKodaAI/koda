import type { Principal } from '@koda/contracts/principal';
import { KodaError, isKodaError, toIso } from '../../kernel';
import type { ComputerSessions } from '../ports';
import { assertActive, orEnd, until, type LiveSession } from './live-session';
import type { Machine } from './machine';
import type { Pictures } from './pictures';
import type { SessionDeps } from './ports';
import { viewOf } from './view';

/**
 * The person has the page (L23 §5.8). The run waits, no action and no picture happens meanwhile, and
 * the end of the time ends the session and holds the run.
 */
export function createTakeOvers(
  deps: SessionDeps,
  machine: Machine,
  pictures: Pictures,
): Pick<ComputerSessions, 'takeOver' | 'takeOverDone'> {
  const { clock, records, runs } = deps;
  const results = new WeakMap<LiveSession, { since: number; until: number | null }>();

  async function turnOf(live: LiveSession) {
    const before = live.tail;
    let done: () => void = () => undefined;
    live.tail = new Promise((resolve) => (done = resolve));
    try {
      await orEnd(live, before);
    } finally {
      void before.then(done);
    }
  }

  return {
    async takeOver(id, { reasonKey, reason, url, signal }) {
      const live = machine.need(id);
      // The action that runs ends first. None can follow, because the state changes at once.
      await turnOf(live);
      await until(live, () => live.row.state !== 'awaiting_approval');
      assertActive(live);
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      const requestedAt = clock.now();
      const minutes = deps.settings.takeOverMinutes();
      const { runId } = live.actor;
      const request = {
        reasonKey,
        ...(reason ? { reason } : {}),
        ...(url ? { url } : {}),
        requestedAt: toIso(requestedAt),
        expiresAt: toIso(requestedAt + minutes * 60_000),
      };
      // How long the person has it is no difference of two times of the day (R5204).
      const since = clock.monotonic();
      const result = { since, until: null as number | null };
      results.set(live, result);
      machine.apply(live, 'takeover_requested', {
        takeover: JSON.stringify(request),
        write(tx) {
          records.log(tx, live.actor, 'computer.takeover_requested', 'system', {
            computerSessionId: id,
            reasonKey,
            ...(url ? { url } : {}),
          });
          records.publish(
            tx,
            'computer.takeover_requested',
            'system',
            { computerSessionId: id, runId, reasonKey },
            runId,
          );
        },
      });
      let expired = false;
      const cancel = clock.setTimer(minutes * 60_000, () => {
        expired = true;
        void machine.finish(live, 'limit', 'timeout');
      });
      live.timers.add(cancel);
      const stopped = () => void machine.finish(live, 'run_ended', 'run_ended');
      signal.addEventListener('abort', stopped, { once: true });
      try {
        runs.setWaiting(runId, 'input');
        await until(live, () => result.until !== null);
        return { takenOverMs: (result.until ?? since) - since };
      } finally {
        cancel();
        live.timers.delete(cancel);
        signal.removeEventListener('abort', stopped);
        if (expired) runs.holdExpired(runId);
        else runs.setWaiting(runId, null);
      }
    },

    async takeOverDone(id, by: Principal) {
      const row = machine.known(id);
      const live = machine.live.get(id);
      const result = live && results.get(live);
      if (!live || !result || row.state !== 'taken_over')
        throw new KodaError('computer.not_taken_over');
      machine.apply(live, 'takeover_done');
      const until = clock.monotonic();
      let afterFrame: string | undefined;
      try {
        if (live.desktop) await orEnd(live, live.desktop.person.reset());
        afterFrame = (await pictures.take(live))?.blobId;
      } catch (error) {
        deps.logger.warn('computer.picture_missing', {
          computerSessionId: id,
          code: isKodaError(error) ? error.code : 'core.internal',
        });
      }
      if (live.row.state !== 'ended') {
        const { runId } = live.actor;
        machine.save(live, (tx) => {
          records.log(tx, live.actor, 'computer.takeover_ended', by, {
            computerSessionId: id,
            by,
            ...(afterFrame ? { afterFrame } : {}),
          });
          records.publish(
            tx,
            'computer.takeover_ended',
            by,
            { computerSessionId: id, runId },
            runId,
          );
        });
        // What the person left in the page is content of the page.
        runs.markSeen(runId, id);
        result.until = until;
        for (const watcher of [...live.watchers]) watcher();
      }
      return viewOf(deps, live);
    },
  };
}
