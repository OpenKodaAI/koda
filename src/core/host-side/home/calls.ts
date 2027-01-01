import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { Gate, Link } from './gate';
import { OFFLINE, type HomeCall, type HostHomeDeps, type Provenance, type Written } from './ports';
import { sendBegin, sendRead, sendWrite, type Found } from './procedure';
import { createSlots } from './slots';
import { MOST_PENDING, type DeferredCalls } from './store';

/** A call of a tool here that the desktop answers (L24b §5.19). */

const BUSY_MS = 1_000;
/** A desktop that knows how a call ended says it at once. Its run is over, so nobody waits longer. */
const ENDED_MS = 2_000;

/** What a parked call ends with when its run was ended and the desktop says that it was not made. */
export const NOT_MADE = 'guardrail.denied';

interface InFlight {
  call: HomeCall;
  by: Provenance;
  waits: boolean;
  /** What it became when its link broke. */
  written?: Written;
}

const codeOf = (error: unknown) => (error instanceof KodaError ? error.code : undefined);
/** The answer is lost and the call may have happened. It keeps its name (edge5#3). */
const unanswered = (error: unknown) => {
  const code = codeOf(error);
  return code === OFFLINE || code === 'rpc.timeout' || code === 'host.busy';
};

/** The first of both: a call goes on at the desktop when its run stops waiting. */
function orStopped<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new KodaError('context.cancelled'));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

export function createCalls(
  deps: Pick<
    HostHomeDeps,
    'db' | 'clock' | 'provenance' | 'hold' | 'patienceMs' | 'toldToStop' | 'killed'
  >,
  gate: Gate,
  store: DeferredCalls,
) {
  const { db, clock } = deps;
  const slot = createSlots();
  const later = (signal: AbortSignal) =>
    orStopped(signal, new Promise<void>((resolve) => void clock.setTimer(BUSY_MS, resolve)));
  /** In the order in which they were sent. */
  const flying = new Set<InFlight>();
  function write(tx: WriteTx, { call, by, waits }: InFlight, always: boolean): Written {
    if (!always && store.pending() >= MOST_PENDING) {
      deps.hold(tx, call.runId);
      return { status: 'deferred_full' };
    }
    store.add(tx, call, by, clock.now());
    gate.behind();
    return { status: waits && deps.hold(tx, call.runId) ? 'held' : 'deferred' };
  }

  /** Every call that has no answer, before any new one is written down. */
  function lost(): void {
    if (!flying.size) return;
    db.write((tx) => {
      for (const one of flying) one.written = write(tx, one, true);
      flying.clear();
    });
  }

  /** A call that its run goes on with: after a hold, or after a start of this Core. */
  function again(call: HomeCall): Written | undefined {
    const row = store.find(call.callId);
    if (!row) return undefined;
    if (row.result_json) return row.result_json;
    if (clock.now() - row.recorded_at >= deps.patienceMs()) return { status: 'deferred' };
    return { status: db.write((tx) => deps.hold(tx, call.runId)) ? 'held' : 'deferred' };
  }

  return {
    lost,
    /** What the run begins with. Nobody waits long for it, so the caller sets the time. */
    async begin(
      runId: string,
      from: 'memory' | 'knowledge',
      query: string,
      signal: AbortSignal,
    ): Promise<Found> {
      const { rootRunId } = deps.provenance(runId);
      const link = gate.reads();
      if (!link) throw new KodaError(OFFLINE);
      return orStopped(signal, sendBegin(link.home, from, { rootRunId, runId }, query));
    },
    async read(call: HomeCall): Promise<Found> {
      const { rootRunId } = deps.provenance(call.runId);
      const { runId, callId, tool, input, signal } = call;
      return slot(runId, signal, async () => {
        const link = gate.reads();
        if (!link) throw new KodaError(OFFLINE);
        return orStopped(signal, sendRead(link.home, { rootRunId, runId, callId, tool, input }));
      });
    },

    async write(call: HomeCall, waits: boolean): Promise<Written> {
      const known = again(call);
      if (known) return known;
      const by = deps.provenance(call.runId);
      const { runId, callId, tool, input, signal } = call;
      return slot(runId, signal, async () => {
        const one: InFlight = { call, by, waits };
        const link = gate.writes();
        if (!link) {
          lost();
          return db.write((tx) => write(tx, one, false));
        }
        flying.add(one);
        try {
          const { rootRunId } = by;
          return await orStopped(
            signal,
            sendWrite(link.home, { rootRunId, runId, callId, tool, input }),
          );
        } catch (error) {
          if (!unanswered(error)) throw error;
          // Its link may be gone and nobody has said so yet. The ones before it go first.
          if (gate.writes() !== link) lost();
          if (one.written) return one.written;
          return db.write((tx) => write(tx, one, true));
        } finally {
          flying.delete(one);
        }
      });
    },

    /**
     * A call that waits for a person at the desktop, and is never written down: MCP and a fill. It
     * is sent again under its name until there is an answer.
     */
    async park<T>(
      { runId, signal }: Pick<HomeCall, 'runId' | 'signal'>,
      send: (
        home: NonNullable<ReturnType<Gate['writes']>>['home'],
        rootRunId: string,
        signal: AbortSignal,
      ) => Promise<T>,
      /** The answer says that the call was not made, and never will be. */
      refused: (answer: T) => boolean,
    ): Promise<T> {
      const { rootRunId } = deps.provenance(runId);
      let sentOn: Link | undefined;
      /**
       * The desktop may know that nothing came of the call (R5331, R5445). To ask again must never
       * begin one. It takes no new call of a run that it stopped. After the kill switch of this
       * host it might, but on the link that carried the call it has that one already.
       */
      async function wasRefused(): Promise<boolean> {
        const link = gate.there();
        if (!link || !(deps.toldToStop(runId) || (deps.killed() && link === sentOn))) return false;
        const enough = new AbortController();
        const cancel = clock.setTimer(ENDED_MS, () => enough.abort());
        try {
          const asked = send(link.home, rootRunId, enough.signal);
          return refused(await orStopped(enough.signal, asked));
        } catch {
          return false;
        } finally {
          cancel();
          enough.abort();
        }
      }
      return slot(runId, signal, async () => {
        for (let first = true; ; first = false) {
          try {
            const link = await gate.whenLive(signal, first);
            sentOn = link;
            try {
              return await orStopped(signal, send(link.home, rootRunId, signal));
            } catch (error) {
              if (signal.aborted || !unanswered(error)) throw error;
              // Ten calls of this run are open there, so this one comes again.
              if (codeOf(error) === 'host.busy') await later(signal);
              else gate.closed(link);
            }
          } catch (error) {
            if (signal.aborted && (await wasRefused())) throw new KodaError(NOT_MADE);
            throw error;
          }
        }
      });
    },
  };
}
export type Calls = ReturnType<typeof createCalls>;
