import { asKodaError, inBackground, type CancelTimer } from '../../kernel';
import type { WriteTx } from '../../db';
import type { Interest, Interests } from './interest';
import type { Jobs } from './jobs';
import type { AccountQueue } from './queue';
import type { EventIntakeDeps, EventResource, PollResult } from './ports';
import type { Recorder, Staged } from './record';
import { createPollNow } from './poll-now';
import { resourceKey, resourceOf, type PollRow } from './rows';

/** Polling (L18 §5.7.2): one row, one timer and one pace per watched resource. */

const MINUTE = 60_000;
const MAX_BACKOFF = 15 * MINUTE;
/** The longest wait a vendor may ask for: a wrong header must not end the events of an account. */
const MAX_ASKED = 60 * MINUTE;
const NETWORK = new Set(['net.unreachable', 'net.timeout']);

export interface PollerDeps extends Pick<
  EventIntakeDeps,
  'db' | 'clock' | 'logger' | 'settings' | 'accounts' | 'links'
> {
  interests: Interests;
  recorder: Recorder;
  jobs: Jobs;
  queue: AccountQueue;
  /** Whether deliveries of the resource arrive by themselves. */
  delivered(resource: EventResource): boolean;
  /** After a reconcile pass, in its transaction: `found` events had not been delivered. */
  reconciled(tx: WriteTx, resource: EventResource, found: number): void;
  /** What the vendor no longer has is gone. Each trigger says so in its history. */
  missed(tx: WriteTx, interest: Interest, from: number): void;
}

export function createPoller(deps: PollerDeps) {
  const { db, clock, interests, jobs, settings } = deps;
  const inFlight = new Map<string, Promise<void>>();
  /** Not before this time, whatever the row says. Only for a row that could not be stored. */
  const held = new Map<string, number>();
  let abort = new AbortController();
  let cancel: CancelTimer | undefined;
  let open = false;

  const rows = () => db.conn.prepare('select * from event_polls').all() as PollRow[];
  const row = ({ source, accountId, resource }: EventResource) =>
    db.conn
      .prepare('select * from event_polls where source = ? and account_id = ? and resource = ?')
      .get(source, accountId, resource) as PollRow | undefined;

  /** The one place that decides how often a resource is read. */
  function pace(interest: Pick<Interest, keyof EventResource | 'pollOnly'>) {
    if (!interest.pollOnly && deps.delivered(interest))
      return { mode: 'reconcile', interval_s: settings.reconcileMinutes() * 60 } as const;
    const least = interests.sourceOf(interest.source)?.minPollSeconds ?? 0;
    return { mode: 'primary', interval_s: Math.max(least, settings.pollSeconds()) } as const;
  }

  /** Makes the rows match what is wanted now. A row that is gone takes its position with it. */
  function reconcileRows(): void {
    const wanted = new Map(
      [...interests.all()].filter(
        ([, interest]) =>
          interests.sourceOf(interest.source)?.adapter !== undefined &&
          deps.accounts.get(interest.accountId)?.status === 'connected' &&
          interests.sourceOf(interest.source)?.needs?.(interest.accountId) === undefined,
      ),
    );
    const now = clock.now();
    const stored = new Map(rows().map((poll) => [resourceKey(resourceOf(poll)), poll]));
    const asked = new Set([...interests.all().keys()]);
    const changes: ((tx: WriteTx) => void)[] = [];
    for (const [key, poll] of stored)
      // An account that is disconnected for a while keeps its position (§5.7.2 "Computer off").
      if (!asked.has(key))
        changes.push((tx) => {
          tx.conn
            .prepare('delete from event_polls where source = ? and account_id = ? and resource = ?')
            .run(poll.source, poll.account_id, poll.resource);
          jobs.forget(tx, resourceOf(poll));
        });
    for (const [key, interest] of wanted) {
      const { mode, interval_s } = pace(interest);
      const poll = stored.get(key);
      if (!poll)
        changes.push((tx) =>
          tx.conn
            .prepare(
              `insert into event_polls (source, account_id, resource, mode, interval_s, next_poll_at)
               values (?, ?, ?, ?, ?, ?)`,
            )
            .run(interest.source, interest.accountId, interest.resource, mode, interval_s, now),
        );
      else if (poll.mode !== mode || poll.interval_s !== interval_s)
        changes.push((tx) =>
          tx.conn
            .prepare(
              `update event_polls set mode = ?, interval_s = ?, next_poll_at = min(next_poll_at, ?)
                where source = ? and account_id = ? and resource = ?`,
            )
            .run(
              mode,
              interval_s,
              // Falling back to polling reads at once: something may be missing already.
              mode === 'primary' && poll.mode === 'reconcile' ? now : now + interval_s * 1_000,
              poll.source,
              poll.account_id,
              poll.resource,
            ),
        );
    }
    const accounts = new Set([...wanted.values()].map(({ accountId }) => accountId));
    db.write((tx) => {
      for (const change of changes) change(tx);
      jobs.sync(tx, accounts);
    });
  }

  const pollable = (poll: PollRow) =>
    deps.accounts.get(poll.account_id)?.status === 'connected' &&
    interests.sourceOf(poll.source)?.adapter !== undefined &&
    interests.sourceOf(poll.source)?.needs?.(poll.account_id) === undefined;

  function save(poll: PollRow, result: PollResult, staged: Staged, interest: Interest): void {
    const resource = resourceOf(poll);
    db.write((tx) => {
      const current = row(resource);
      // Turned off or started over while the answer was on its way.
      if (!current || current.cursor !== poll.cursor) return deps.recorder.abandon(staged);
      const found = deps.recorder.commit(tx, staged);
      const now = clock.now();
      tx.conn
        .prepare(
          `update event_polls set cursor = ?, next_poll_at = ?, failures = 0, last_error = null
            where source = ? and account_id = ? and resource = ?`,
        )
        .run(
          result.cursor,
          Math.max(result.nextPollAt, now + current.interval_s * 1_000),
          poll.source,
          poll.account_id,
          poll.resource,
        );
      if (result.gap && poll.cursor !== null) deps.missed(tx, interest, now);
      if (result.gap || poll.cursor === null) deps.links.missed?.(tx, resource);
      if (poll.mode === 'reconcile') deps.reconciled(tx, resource, found);
      jobs.recovered(tx, resource, 'poll');
      jobs.ended(tx, poll.account_id, null);
    });
  }

  function fail(poll: PollRow, error: unknown): void {
    const { code, messageRef } = asKodaError(error);
    const failures = poll.failures + 1;
    const backoff = Math.min(MAX_BACKOFF, poll.interval_s * 1_000 * 2 ** Math.min(failures, 8));
    const asked = Number(messageRef.params?.['retryAfterMs'] ?? 0);
    const wait = Math.max(backoff, Number.isFinite(asked) ? Math.min(asked, MAX_ASKED) : 0);
    deps.logger.warn('event poll failed', { source: poll.source, code });
    db.write((tx) => {
      const { changes } = tx.conn
        .prepare(
          `update event_polls set failures = ?, last_error = ?, next_poll_at = ?
            where source = ? and account_id = ? and resource = ?`,
        )
        .run(failures, code, clock.now() + wait, poll.source, poll.account_id, poll.resource);
      if (changes === 0) return;
      jobs.failing(tx, resourceOf(poll), 'poll', code);
      jobs.ended(tx, poll.account_id, { code, network: NETWORK.has(code) });
    });
  }

  async function one(poll: PollRow, signal: AbortSignal): Promise<void> {
    const resource = resourceOf(poll);
    const interest = interests.of(resource);
    const adapter = interests.sourceOf(poll.source)?.adapter;
    // Nobody asks for it any more: the row goes, or the timer would find it due again at once.
    if (!interest) return reconcileRows();
    if (!adapter || !pollable(poll)) return;
    db.write((tx) => jobs.running(tx, poll.account_id));
    try {
      const result = await adapter.poll(resource, poll.cursor, signal, interest);
      const told = poll.cursor !== null && result.gap !== true;
      const staged = await deps.recorder.stage(
        resource,
        result.events,
        // The first look takes the position and keeps the items. What was there is no news.
        { via: 'poll', wanted: (name) => told && interest.events.has(name) },
      );
      if (signal.aborted) return deps.recorder.abandon(staged);
      save(poll, result, staged, interest);
    } catch (error) {
      if (!signal.aborted) fail(poll, error);
    }
  }

  function launch(poll: PollRow): void {
    const key = resourceKey(resourceOf(poll));
    const { signal } = abort;
    const work = deps.queue
      .run(poll, async () => {
        const current = row(resourceOf(poll));
        if (current && !signal.aborted) await one(current, signal);
      })
      .then(() => void held.delete(key))
      .catch((error: unknown) => {
        // The time of the next poll could not be stored. Without a wait it would run again at once.
        held.set(key, clock.now() + MINUTE);
        deps.logger.warn('event poll stopped', { code: asKodaError(error).code });
      })
      .finally(() => {
        inFlight.delete(key);
        inBackground(deps.logger, 'event polls', arm);
      });
    inFlight.set(key, work);
  }

  function arm(): void {
    cancel?.();
    cancel = undefined;
    if (!open) return;
    const now = clock.now();
    const waiting = rows().filter(
      (poll) => !inFlight.has(resourceKey(resourceOf(poll))) && pollable(poll),
    );
    const dueOf = (poll: PollRow) =>
      Math.max(poll.next_poll_at, held.get(resourceKey(resourceOf(poll))) ?? 0);
    for (const poll of waiting) if (dueOf(poll) <= now) launch(poll);
    const next = Math.min(...waiting.map(dueOf).filter((due) => due > now), Infinity);
    if (Number.isFinite(next)) cancel = clock.setTimer(Math.min(next - now, MAX_BACKOFF), arm);
  }

  const pollNow = createPollNow({
    ...deps,
    rows: () => (open ? rows().filter(pollable) : []),
    busy: (poll) => inFlight.has(resourceKey(resourceOf(poll))),
    arm,
  });

  const refresh = () => {
    if (!open) return;
    reconcileRows();
    arm();
  };

  return {
    start() {
      open = true;
      abort = new AbortController();
      db.write((tx) => jobs.reset(tx));
      refresh();
    },
    /** Triggers, links, accounts, settings or a subscription changed. */
    refresh,
    /** "Sync now" (L22 §5.6). */
    pollNow,
    pace,
    cursorOf: (resource: EventResource) => row(resource)?.cursor ?? null,
    async idle() {
      while (inFlight.size > 0) await Promise.all(inFlight.values());
    },
    async stop() {
      open = false;
      cancel?.();
      cancel = undefined;
      abort.abort();
      await Promise.all(inFlight.values());
    },
  };
}

export type Poller = ReturnType<typeof createPoller>;
