import { KodaError } from './errors';

/**
 * Change-feed topics (L00 §4.6 registry, L01 §5.8 grammar). Zod-free: the Core, main and
 * the renderer use the same parser. A topic has one of three forms:
 *
 * | Form       | Written as          | Stored as (`topic`, `entity_id`) | A subscriber filtering on it receives    |
 * | ---------- | ------------------- | -------------------------------- | ---------------------------------------- |
 * | collection | `agents`            | (`agents`, id of the changed row)| every row with that `topic`              |
 * | entity     | `agent:<id>`        | (`agents`, `<id>`)               | rows of that collection and `entity_id`  |
 * | scoped     | `memory:agent:<id>` | (`memory`, `agent:<id>`)         | rows of that `topic` and `entity_id`     |
 *
 * Parsing: no `:` → collection; otherwise split at the first `:` into prefix and rest; a prefix in
 * `ENTITY_PREFIXES` is an entity topic, one in `SCOPED_PREFIXES` a scoped topic, anything else is
 * invalid. Scoped rows carry `op: 'invalidate'` unless the owner names the changed entity elsewhere.
 */

/** Collections with an entity form: entity prefix → collection (L01 §5.8). */
export const ENTITY_PREFIXES = {
  agent: 'agents',
  conversation: 'conversations',
  task: 'tasks',
  automation: 'automations',
  integration: 'integrations',
  repo: 'repos',
  worktree: 'worktrees',
  host: 'hosts',
  terminal: 'terminals',
} as const;

/** Scoped collections and the scope values each accepts (L01 §5.8). */
export const SCOPED_PREFIXES = {
  /** `agent:<agt_id>` or `workspace` (L11). */
  memory: 'memory',
  /** `<agt_id>` (L13). */
  knowledge: 'knowledge',
  /** `<agt_id>` (L14). */
  artifacts: 'artifacts',
  /** `<ses_id>` (L08). */
  jobs: 'jobs',
} as const;

/**
 * Collections with no entity or scoped form (L01 §5.8). Their rows may still carry an `entity_id`;
 * subscribers filter them by collection only. `taskSources` and `vault` are in L00 §4.6 but were
 * missing from the L01 §5.8 list; they have no entity form either.
 */
export const PLAIN_COLLECTIONS = [
  'workflow',
  'taskSources',
  'inbox',
  'providers',
  'mcp',
  'skills',
  'templates',
  'tools',
  'guardrails',
  'git-profiles',
  'pulls',
  'issues',
  'pipelines',
  'devices',
  'remote',
  'computer',
  'settings',
  'profile',
  'usage',
  'status',
  'app',
  'vault',
  'voice',
] as const;

export type EntityPrefix = keyof typeof ENTITY_PREFIXES;
export type ScopedPrefix = keyof typeof SCOPED_PREFIXES;
export type TopicCollection =
  | (typeof ENTITY_PREFIXES)[EntityPrefix]
  | (typeof SCOPED_PREFIXES)[ScopedPrefix]
  | (typeof PLAIN_COLLECTIONS)[number];

/** Search reacts to index edits and to changes in the account allowed to view a pull. */
export const SEARCH_TOPICS = [
  'agents',
  'conversations',
  'artifacts',
  'repos',
  'worktrees',
  'pulls',
  'integrations',
  'git-profiles',
  'tasks',
  'automations',
] as const satisfies readonly TopicCollection[];

/** Every collection name: the only values the `change_feed.topic` column may hold. */
export const TOPIC_COLLECTIONS: readonly TopicCollection[] = [
  ...Object.values(ENTITY_PREFIXES),
  ...Object.values(SCOPED_PREFIXES),
  ...PLAIN_COLLECTIONS,
];

/** The collections M1 producers publish on (breakdown §2.3): agents, templates, conversations… */
export const M1_TOPIC_COLLECTIONS: readonly TopicCollection[] = [
  'agents',
  'templates',
  'conversations',
  'settings',
  'profile',
  'vault',
  'app',
  'inbox',
];

/**
 * The collections M2 producers add (M2 breakdown §2.3): `providers` (every L04 command; usage
 * windows coalesced to one change per second, L04 §8) and `usage` (`usage.recorded`, coalesced to
 * one change per second, L21 §3).
 */
export const M2_TOPIC_COLLECTIONS: readonly TopicCollection[] = ['providers', 'usage'];

export type ParsedTopic =
  | { form: 'collection'; collection: TopicCollection }
  | { form: 'entity'; collection: TopicCollection; entityId: string }
  | { form: 'scoped'; collection: TopicCollection; scope: string };

/** A stored change-feed row as far as topic matching is concerned. */
export interface StoredTopic {
  topic: string;
  entityId: string | null;
}

/** Entity ids and scope ids: no `:`, no whitespace, ≤ 128 chars (`agt_01J…`, `hst_local`, `github`). */
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const COLLECTIONS: ReadonlySet<string> = new Set(TOPIC_COLLECTIONS);

function hasKey<T extends object>(table: T, key: string): key is Extract<keyof T, string> {
  return Object.hasOwn(table, key);
}

function prefixedId(value: string, prefix: string): boolean {
  return value.startsWith(`${prefix}_`) && value.length > prefix.length + 1 && ID.test(value);
}

function isValidScope(prefix: ScopedPrefix, scope: string): boolean {
  switch (prefix) {
    case 'memory':
      return (
        scope === 'workspace' ||
        (scope.startsWith('agent:') && prefixedId(scope.slice('agent:'.length), 'agt'))
      );
    case 'knowledge':
    case 'artifacts':
      return prefixedId(scope, 'agt');
    case 'jobs':
      return prefixedId(scope, 'ses');
  }
}

export function isTopicCollection(value: string): value is TopicCollection {
  return COLLECTIONS.has(value);
}

/** Parses a topic in the L01 §5.8 grammar; `undefined` when invalid. */
export function parseTopic(topic: string): ParsedTopic | undefined {
  const cut = topic.indexOf(':');
  if (cut < 0)
    return isTopicCollection(topic) ? { form: 'collection', collection: topic } : undefined;
  const prefix = topic.slice(0, cut);
  const rest = topic.slice(cut + 1);
  if (hasKey(ENTITY_PREFIXES, prefix)) {
    return ID.test(rest)
      ? { form: 'entity', collection: ENTITY_PREFIXES[prefix], entityId: rest }
      : undefined;
  }
  if (hasKey(SCOPED_PREFIXES, prefix)) {
    return isValidScope(prefix, rest)
      ? { form: 'scoped', collection: SCOPED_PREFIXES[prefix], scope: rest }
      : undefined;
  }
  return undefined;
}

export function isValidTopic(topic: string): boolean {
  return parseTopic(topic) !== undefined;
}

/**
 * How a change to `topic` is stored. A collection topic needs the changed row's id from the caller
 * (`entityId`, null when the change has no single row); entity and scoped topics carry their own.
 */
export function toStoredTopic(topic: string, entityId: string | null = null): StoredTopic {
  const parsed = parseTopic(topic);
  if (!parsed)
    throw new KodaError('core.internal', { detail: `invalid change-feed topic ${topic}` });
  switch (parsed.form) {
    case 'collection':
      return { topic: parsed.collection, entityId };
    case 'entity':
      return { topic: parsed.collection, entityId: parsed.entityId };
    case 'scoped':
      return { topic: parsed.collection, entityId: parsed.scope };
  }
}

/** Whether a stored row reaches a subscriber of `subscription` (a topic string or parsed topic). */
export function topicMatches(subscription: string | ParsedTopic, row: StoredTopic): boolean {
  const parsed = typeof subscription === 'string' ? parseTopic(subscription) : subscription;
  if (!parsed || parsed.collection !== row.topic) return false;
  switch (parsed.form) {
    case 'collection':
      return true;
    case 'entity':
      return row.entityId === parsed.entityId;
    case 'scoped':
      return row.entityId === parsed.scope;
  }
}

/** `agent:<id>`, `conversation:<id>`, …: the entity topic of one row. */
export function entityTopic(prefix: EntityPrefix, id: string): string {
  const topic = `${prefix}:${id}`;
  if (!ID.test(id))
    throw new KodaError('core.internal', { detail: `invalid entity topic ${topic}` });
  return topic;
}

/** `memory:agent:<id>`, `knowledge:<agentId>`, …: a scoped topic. */
export function scopedTopic(prefix: ScopedPrefix, scope: string): string {
  if (!isValidScope(prefix, scope))
    throw new KodaError('core.internal', { detail: `invalid ${prefix} scope ${scope}` });
  return `${prefix}:${scope}`;
}
