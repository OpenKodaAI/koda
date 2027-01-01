import { parseTopic, topicMatches, type ParsedTopic } from '@koda/contracts/topics';

/** A change-feed item in stored form (L01 §3.4). */
export interface FeedItem {
  seq: number;
  topic: string;
  entityId: string | null;
  op: 'upsert' | 'delete' | 'invalidate';
}

const devBuild = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;

/**
 * Parses the topics of a cache entry once (L30 §5.6). A topic that does not parse is a
 * programming error: an assertion in development, ignored in production.
 */
export function parseEntryTopics(topics: readonly string[]): ParsedTopic[] {
  const parsed: ParsedTopic[] = [];
  for (const topic of topics) {
    const value = parseTopic(topic);
    if (value) parsed.push(value);
    else if (devBuild) throw new Error(`invalid topic ${topic}`);
  }
  return parsed;
}

/**
 * Whether a feed item reaches an entry topic: same collection, and the entry topic has no
 * entity id or the same one (L01 §5.8 three-form grammar, via `@koda/contracts/topics`).
 */
export function itemMatches(entryTopic: ParsedTopic, item: FeedItem): boolean {
  return topicMatches(entryTopic, { topic: item.topic, entityId: item.entityId });
}

/** The `topicEntity` of a feed row or command: `'<collection>/<entityId>'` (L30 §2.2). */
export function topicEntity(collection: string, entityId: string | null): string {
  return `${collection}/${entityId ?? ''}`;
}

/** True when the entry topic names exactly this entity (its `get` entry, for `op: 'delete'`). */
export function isEntityTopicOf(entryTopic: ParsedTopic, item: FeedItem): boolean {
  return (
    entryTopic.form === 'entity' &&
    entryTopic.entityId === item.entityId &&
    itemMatches(entryTopic, item)
  );
}
