import { createWorkEvents, type WriteTx } from '../../db';
import { createProjection } from '../needs-you/project';
import { countRows } from '../needs-you/store';
import { CONSUMED_EVENTS, DEFERRED_EVENTS, INBOX_EVENTS, PUSH_EVENTS } from './events';
import { createProducers } from './handle';
import type { InboxConsumerDeps, InboxConsumers } from './ports';

/**
 * The `inbox` and `needs-you` consumers (L25 §3.4) over the shared durable consumers (R4104). The
 * inbox consumer runs first, so the needs-you row finds the item that stands for it. A missing
 * needs-you cursor, or an event that kept failing, rebuilds the rows from runs and approvals
 * (AC 23). A missing inbox cursor starts at the newest event, so an import repeats no item.
 */
export function createInboxConsumers(deps: InboxConsumerDeps): InboxConsumers {
  const { db, feed, bus } = deps;
  const producers = createProducers(deps);
  const projection = createProjection(deps);
  const events = createWorkEvents(deps);

  /** A projection change: the `inbox` feed topic refetches and `needs_you.changed` follows. */
  function announce(tx: WriteTx): void {
    feed.append(tx, [{ topic: 'inbox', entityId: null, op: 'invalidate' }]);
    const count = countRows(tx);
    tx.afterCommit(() => bus.emit('needs_you.changed', { count }));
  }

  function rebuild(tx: WriteTx): void {
    const had = countRows(tx);
    producers.rebuild(tx);
    projection.rebuild(tx);
    if (had > 0 || countRows(tx) > 0) announce(tx);
  }

  events.consume({
    name: 'inbox',
    events: INBOX_EVENTS,
    handle(event, tx) {
      if (event.name.startsWith('mcp.') && event.principal !== 'system') return;
      producers.closeForms(event, tx);
      producers.apply(event, tx);
    },
  });
  events.consume({
    name: 'needs-you',
    events: [...CONSUMED_EVENTS, ...PUSH_EVENTS, ...DEFERRED_EVENTS],
    handle(event, tx) {
      if (projection.apply(event, tx)) announce(tx);
    },
    rebuild,
  });

  return {
    start() {
      events.start();
      // Boot consistency (adv-m3 renderer #14): the rows match the runs and approvals as stored,
      // whatever an earlier process passed over.
      db.write(rebuild);
    },
    stop: events.stop,
    drain: events.drain,
    rebuild: () => db.write(rebuild),
  };
}
