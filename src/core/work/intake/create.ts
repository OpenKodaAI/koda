import { createEventCursors, type WorkEvents, type WriteTx } from '../../db';
import { inBackground, asKodaError } from '../../kernel';
import { createCatalog } from './catalog';
import { createDeliveries } from './delivery';
import { createDispatch } from './dispatch';
import { createEventHandOver, createPositions } from './hand-over';
import { createHooksAtVendor } from './hooks';
import { createInstalledIntake } from './installed';
import { createLeftovers } from './leftovers';
import { createInterests } from './interest';
import { createJobs } from './jobs';
import { createMatcher } from './match';
import { createNotes } from './notes';
import { createPaths } from './paths';
import { createPoller } from './poller';
import type { EventIntakeDeps } from './ports';
import { createAccountQueue } from './queue';
import { createOtherReceivers } from './receivers';
import { createRecorder } from './record';
import type { KeySet } from './google-jwt';
import { createSchemes } from './schemes';
import { createStates } from './states';
import { pruneStore } from './store';
import { createStreams } from './streams';
import { createSubscriptions } from './subscriptions';
import { createUpkeep } from './upkeep';
import { createVendorWrites } from './writes';

/** The intake of events from connected apps (L18 §5.7): one place where every path comes together. */

const DAY = 24 * 3_600_000;

export function createEventIntake(
  deps: EventIntakeDeps & { workEvents: WorkEvents; googleKeys: () => Promise<KeySet> },
) {
  const { db, clock, listener, logger } = deps;
  let abort = new AbortController();
  let open = false;
  let queued = false;
  let cancelPrune = () => {};
  const waiters = new Set<() => void>();

  const eventCursors = createEventCursors(deps);
  const interests = createInterests(deps);
  const jobs = createJobs(deps);
  const notes = createNotes(deps);
  const queue = createAccountQueue();
  const writes = createVendorWrites(deps);
  const recorder = createRecorder({ ...deps, sourceOf: interests.sourceOf, writes });
  const matcher = createMatcher({ ...deps, interests, writes });
  const dispatch = createDispatch({ ...deps, matcher, interests, writes });
  const states = createStates({ ...deps, interests, jobs, notes, changed: refresh });
  const hooks = createHooksAtVendor({ ...deps, interests, notes, states });
  const poller = createPoller({
    ...deps,
    interests,
    recorder,
    jobs,
    queue,
    delivered: (resource) => states.of(resource)?.state === 'verified',
    reconciled: states.reconciled,
    missed(tx, { automationIds }, from) {
      const now = clock.now();
      for (const id of new Set(automationIds))
        deps.automations.skip(tx, id, {
          reason: 'missed',
          ref: `missed:${now}`,
          from,
          to: now,
          count: 1,
        });
    },
  });
  const leftovers = createLeftovers({ ...deps, hooks });
  const subscriptions = createSubscriptions({
    ...deps,
    interests,
    states,
    notes,
    hooks,
    leftovers,
    changed: refresh,
    settled: (_id, until) =>
      new Promise((resolve) => {
        const end = () => {
          cancel();
          waiters.delete(end);
          resolve();
        };
        const cancel = clock.setTimer(Math.max(0, until - clock.now()), end);
        waiters.add(end);
      }),
  });
  const others = createOtherReceivers({ ...deps, interests, states, subscriptions });
  const upkeep = createUpkeep({
    ...deps,
    interests,
    states,
    notes,
    hooks,
    subscriptions,
    others,
    leftovers,
  });
  const streams = createStreams({ ...deps, interests, recorder, queue });
  const pathOf = createPaths({
    ...deps,
    interests,
    delivered: (resource, receiver) => states.of(resource, receiver)?.state === 'verified',
    pollSeconds: (resource) => poller.pace({ ...resource, pollOnly: true }).interval_s,
  });
  const deliveries = createDeliveries({
    ...deps,
    interests,
    recorder,
    states,
    schemes: createSchemes({ googleKeys: deps.googleKeys, now: clock.now }),
    queue,
    cursorOf: poller.cursorOf,
    urlOf: hooks.urlOf,
    signal: () => abort.signal,
  });
  // Before the listener is asked for the first time (§5.5).
  listener.add('/events/', deliveries.route, () => states.all().length > 0, {
    ask: deliveries.challenge,
    tokens: hooks.relayed,
  });
  dispatch.register(deps.workEvents);

  /** Many rows can change in one commit. The rows are compared once after it. */
  function refresh(): void {
    for (const end of [...waiters]) end();
    if (!open || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!open) return;
      // A throw in a microtask would end the Core.
      inBackground(logger, 'event subscriptions', upkeep.run);
      inBackground(logger, 'event polls', poller.refresh);
      inBackground(logger, 'event streams', streams.refresh);
      listener
        .sync()
        .catch((error: unknown) =>
          logger.warn('webhook listener failed', { code: asKodaError(error).code }),
        );
    });
  }

  function prune(): void {
    const unsigned = deps.sources
      .filter(({ webhook }) =>
        ['github', 'gitlab', 'sentry', 'jira', 'bitbucket', 'google-channel', 'whatsapp'].includes(
          webhook?.scheme ?? '',
        ),
      )
      .map(({ source }) => source);
    cancelPrune = clock.setTimer(DAY, prune);
    inBackground(logger, 'old deliveries', () => {
      db.write((tx) => pruneStore(tx.conn, clock.now(), unsigned));
      recorder.sweep();
    });
  }

  return {
    service: subscriptions.service,
    catalog: createCatalog(deps),
    /** How the events of a trigger arrive now (§3.1 `eventDelivery`). */
    pathOf,
    /** For a place that fires event automations instead of this computer (§5.13.3). */
    handOver: createEventHandOver({ ...deps, interests, matcher, load: dispatch.load }),
    /** For a host: what its installs bring and take home (§5.13.3). */
    installed: createInstalledIntake({
      ...{ ...deps, interests, notes, positionOf: createPositions(db), changed: refresh },
      decided: () => ({ through: eventCursors.get('triggers') ?? 0, waiting: dispatch.waiting() }),
    }),
    /** For the calls of integration tools (§5.12). */
    writes,
    refresh,
    /** The `integration-events` jobs of the status bar (L22 §5.6). */
    sync: { kind: 'integration-events' as const, runNow: poller.pollNow },
    start(): void {
      open = true;
      abort = new AbortController();
      prune();
      upkeep.start();
      dispatch.start();
      poller.start();
      streams.start();
    },
    /** In the transaction that removes the account, before its id leaves the rows (R4110). */
    accountRemoving(tx: WriteTx, accountId: string): void {
      leftovers.forget(tx, accountId);
      for (const row of states.all().filter((stored) => stored.account_id === accountId)) {
        deps.secrets.remove(tx, row.id, 'system');
        notes.drop(tx, row.id);
        jobs.forget(tx, { source: row.source, accountId, resource: row.resource });
      }
      for (const table of [
        'event_subscriptions',
        'event_polls',
        'event_items',
        'event_keys',
        'vendor_writes',
      ])
        tx.conn.prepare(`delete from ${table} where account_id = ?`).run(accountId);
      tx.conn
        .prepare("delete from sync_jobs where kind = 'integration-events' and target_id = ?")
        .run(accountId);
      tx.afterCommit(refresh);
    },
    /** Delete everything, before the grants are revoked (L02 §5.11). */
    removeVendorHooks: () => hooks.wipe(states.all(), leftovers.all()),
    async idle(): Promise<void> {
      await Promise.resolve();
      await poller.idle();
      await deliveries.idle();
      await upkeep.idle();
      await dispatch.idle();
    },
    async stop(): Promise<void> {
      open = false;
      abort.abort();
      cancelPrune();
      for (const end of [...waiters]) end();
      writes.stop();
      await Promise.all([poller.stop(), streams.stop(), upkeep.stop(), dispatch.stop()]);
      await deliveries.idle();
    },
  };
}

export type EventIntake = ReturnType<typeof createEventIntake>;
