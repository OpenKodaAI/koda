import type { Kernel } from './types';

/**
 * Calls `listener` after each commit that changed an account of an integration. A removal has an
 * event of its own, but an account that expired says so only in the event log.
 */
export function onAccountChange(k: Pick<Kernel, 'bus' | 'db' | 'feed'>, listener: () => void) {
  const changed = k.db.conn.prepare(
    "select 1 from change_feed where change_seq > ? and topic = 'integration' limit 1",
  );
  let head = k.feed.head();
  return k.bus.on('feed.appended', (event) => {
    const prior = head;
    head = event.head;
    if (changed.get(prior)) listener();
  });
}
