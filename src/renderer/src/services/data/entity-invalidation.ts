import { asRecord } from '../procedures';
import type { QueryCache } from './query-cache';

/** Families with a query that hangs on one entity and is not the entity itself. */
const FAMILIES: ReadonlySet<string> = new Set([
  'tasks',
  'channels',
  'bridge',
  'eventSubscriptions',
  'automations',
  'routines',
]);

/**
 * Commands often answer something else than what a screen shows: `tasks.start` a run,
 * `channels.addMember` the conversation and not its members, `bridge.unpair` nothing. The
 * change-feed item of the user's own command is skipped as already applied (L30 §5.4), so what the
 * answer did not replace is read again here.
 */
export function invalidateAround(
  cache: QueryCache,
  path: string,
  entity: string,
  value: unknown,
): void {
  if (!FAMILIES.has(path.slice(0, path.indexOf('.')))) return;
  const id = entity.slice(entity.indexOf('/') + 1);
  const answered = asRecord(value)['id'] === id;
  for (const entry of cache.all()) {
    if (!entry.topics.some((topic) => topic.form === 'entity' && topic.entityId === id)) continue;
    if (answered && asRecord(entry.data)['id'] === id) continue;
    cache.invalidate(entry);
  }
}
