import type { Principal } from '@koda/contracts/principal';
import type { ComputerEndReason, ComputerPause } from '@koda/contracts/views/computer';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { refusal, type LiveSession } from './live-session';
import type { SessionDeps } from './ports';
import { pauseOf } from './pause';
import { screenWindows } from './screen';
import { sessionRows, toView, type SessionRow, type SessionRows } from './rows';
import { next, type SessionEvent } from './states';

/** How long an end waits for what is still inside the page or the driver (L23 §5.7). */
export const END_BUDGET_MS = 800;

export interface Change {
  pause_cause?: ComputerPause;
  takeover?: string;
  end_reason?: ComputerEndReason;
  /** The event of the session log and the news of the change, in its transaction. */
  write?(tx: WriteTx): void;
}

/** The sessions in memory and the only code that changes `state` (L23 §4.1). */
export interface Machine {
  readonly rows: SessionRows;
  readonly live: ReadonlyMap<string, LiveSession>;
  add(live: LiveSession): void;
  /** The session, also one that ended. Rejects with `computer.not_found`. */
  known(id: string): SessionRow;
  /** Rejects with `computer.not_found` or `computer.ended`. */
  need(id: string): LiveSession;
  of(runId: string, kind?: LiveSession['kind']): LiveSession | undefined;
  /**
   * False: the event cannot occur in this state and nothing happened. A change of the screens that
   * came too early for a pause turns the next `active` into `paused`.
   */
  apply(live: LiveSession, event: SessionEvent, change?: Change): boolean;
  /** Writes other columns of the row. */
  save(live: LiveSession, write: (tx: WriteTx) => void): void;
  /**
   * Ends the session. Resolves when nothing can touch the page or the screen any more, or after
   * the budget.
   */
  finish(
    live: LiveSession,
    event: Extract<SessionEvent, 'stop' | 'limit' | 'run_ended' | 'error' | 'denied'>,
    reason: ComputerEndReason,
    by?: Principal,
  ): Promise<void>;
  /** The event of the action that runs, once. */
  record(tx: WriteTx, live: LiveSession, result: 'ok' | 'denied' | 'error', code?: string): void;
  onEnded(listener: (live: LiveSession) => void): () => void;
}

/** From these states the row can still end when the table has no such event. */
const FORCED: SessionEvent = 'stop';

/** What an action left behind. A picture that failed leaves the one before it. */
const pictureOf = ({ action }: LiveSession) => action?.after ?? action?.before;

export function createMachine(deps: SessionDeps): Machine {
  const { db, clock, records } = deps;
  const rows = sessionRows(db);
  const sessions = new Map<string, LiveSession>();
  const listeners = new Set<(live: LiveSession) => void>();

  function changed(tx: WriteTx, { id }: Pick<LiveSession, 'id'>, lastFrame?: string) {
    const row = rows.get(id);
    if (row) records.show(tx, toView(row), { lastFrame });
    deps.feed.append(tx, [{ topic: 'computer', entityId: id, op: 'upsert' }]);
  }

  function refresh(live: LiveSession) {
    const row = rows.get(live.id);
    // The conversation was deleted with its rows.
    if (row) live.row = row;
    else live.row = { ...live.row, state: 'ended', end_reason: 'run_ended', ended_at: clock.now() };
  }

  /** A context whose session waits for the person is not idle (L23 §5.1). */
  function hold(live: LiveSession) {
    if (!live.lease) return;
    const waits = !['active', 'ended'].includes(live.row.state);
    deps.browser.setInUse(live.lease.contextId, live.id, waits);
  }

  const machine: Machine = {
    rows,
    live: sessions,
    add: (live) => void sessions.set(live.id, live),
    known(id) {
      const row = sessions.get(id)?.row ?? rows.get(id);
      if (!row) throw new KodaError('computer.not_found');
      return row;
    },
    need(id) {
      const live = sessions.get(id);
      if (live) return live;
      machine.known(id);
      throw new KodaError('computer.ended');
    },
    of: (runId, kind) =>
      [...sessions.values()].find(
        (live) => live.actor.runId === runId && (kind === undefined || live.kind === kind),
      ),
    apply(live, event, change = {}) {
      const to = next(live.row.state, event);
      if (to === 'ignored' || to === 'rejected') return false;
      const same = to === live.row.state;
      if (event === 'display_changed' && same) {
        live.screensChanged = true;
        return true;
      }
      if (same && !change.write) return true;
      const late = to === 'active' && live.screensChanged ? 'display_changed' : undefined;
      const state = late ? 'paused' : to;
      const cause = late ?? change.pause_cause;
      const picture = pictureOf(live);
      db.write((tx) => {
        if (!same)
          rows.move(tx, live.id, {
            state,
            pause_cause: state === 'paused' ? (cause ?? null) : null,
            takeover: state === 'taken_over' ? (change.takeover ?? null) : null,
            end_reason: state === 'ended' ? (change.end_reason ?? 'failed') : null,
            ended_at: state === 'ended' ? clock.now() : null,
          });
        change.write?.(tx);
        if (late) pauseOf(records, live, late).write(tx);
        changed(tx, live, picture);
      });
      if (late) live.screensChanged = false;
      refresh(live);
      hold(live);
      for (const watcher of [...live.watchers]) watcher();
      return true;
    },
    save(live, write) {
      const picture = pictureOf(live);
      db.write((tx) => {
        write(tx);
        changed(tx, live, picture);
      });
      refresh(live);
    },
    record(tx, live, result, code) {
      const { action } = live;
      if (!action) return;
      delete live.action;
      rows.counted(tx, live.id);
      const at = { ...live.actor, stepId: action.stepId };
      records.log(tx, at, 'computer.action', 'system', {
        computerSessionId: live.id,
        n: live.row.action_count + 1,
        class: action.class,
        action: action.name,
        params: action.params as never,
        result,
        ...(code ? { errorCode: code } : {}),
        ...(action.before ? { beforeFrame: action.before } : {}),
        ...(action.after ? { afterFrame: action.after } : {}),
        durationMs: clock.monotonic() - action.startedAt,
      });
    },
    finish(live, event, reason, by = 'system') {
      if (live.closing) return live.closing;
      // An error can meet a session that waits for the person. It ends there too.
      const allowed = next(live.row.state, event) === 'ended' ? event : FORCED;
      let closed: () => void = () => undefined;
      live.closing = new Promise((resolve) => (closed = resolve));
      for (const cancel of live.timers) cancel();
      try {
        machine.apply(live, allowed, {
          end_reason: reason,
          write(tx) {
            machine.record(tx, live, 'error', 'computer.ended');
            records.log(tx, live.actor, 'computer.ended', by, {
              computerSessionId: live.id,
              reason,
            });
            records.publish(
              tx,
              'computer.session_ended',
              by,
              { computerSessionId: live.id, runId: live.actor.runId, kind: live.kind, reason },
              live.actor.runId,
            );
          },
        });
      } catch (error) {
        // The screen matters more than the row, which the next start repairs.
        deps.logger.error('computer.end_not_stored', { error });
        live.row = { ...live.row, state: 'ended', end_reason: reason, ended_at: clock.now() };
        for (const watcher of [...live.watchers]) watcher();
      }
      live.stop.abort(refusal(live));
      sessions.delete(live.id);
      void tearDown(deps, live).then(() => {
        closed();
        for (const listener of listeners) listener(live);
      });
      return live.closing;
    },
    onEnded(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return machine;
}

/** Nothing here may keep a stop waiting: a hung page or driver ends with the budget. */
async function tearDown(deps: SessionDeps, live: LiveSession): Promise<void> {
  const quiet = (work: Promise<unknown> | undefined) => work?.catch(() => undefined);
  const { desktop } = live;
  desktop?.person.stop();
  deps.frames.forget(live.id);
  let settled = false;
  const release = () => quiet(desktop?.driver.releaseAll());
  // Once at once, and again after a call that was inside: its key can have gone down since.
  const calm = (async () => {
    await release();
    const inside = live.inside.size > 0;
    while (live.inside.size > 0) await Promise.all([...live.inside]);
    settled = true;
    if (inside) await release();
  })();
  const work = Promise.all([
    calm,
    live.kind === 'browser' ? quiet(deps.browser.close(live.actor.runId)) : undefined,
  ]);
  if (live.platform) void quiet(screenWindows(live.platform.host).hide(live));
  let cancel: () => void = () => undefined;
  const limit = new Promise<void>((resolve) => {
    cancel = deps.clock.setTimer(END_BUDGET_MS, resolve);
  });
  await Promise.race([work, limit]);
  cancel();
  if (!settled) deps.logger.warn('computer.end_over_budget', { computerSessionId: live.id });
}
