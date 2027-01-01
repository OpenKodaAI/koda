import * as z from 'zod';
import { pullSearchTarget, SEARCH_TITLE_MAX } from '../lib/pull-query';
export { SEARCH_TITLE_MAX };
import { idSchema } from '../schemas/ids';
import { TextSchema } from '../text';

/**
 * Quick search results (L25 §3.1, §5.1). M1 indexes agents and conversations only (breakdown §2.2);
 * the other kinds of `search_docs` (§2.1) join `SearchHitSchema` at their milestone. Commands and
 * settings are ranked by the renderer and never come from the Core (§5.3).
 */

/** Longest query `search.query` accepts (L25 §3.1). */
export const SEARCH_QUERY_MAX = 200;
/** Hits per group without a scope, and the most a scoped query returns (L25 §5.1 rule 6). */
export const SEARCH_GROUP_DEFAULT_LIMIT = 5;
export const SEARCH_LIMIT_MAX = 50;

/**
 * Groups the Core answers, in the palette's order (L25 §5.1 rule 6): Agents · Conversations ·
 * Tasks · Automations · Artifacts · Projects & pull requests. Commands and settings are the
 * renderer's. At M1 only `agents` and `conversations` ever hold hits.
 */
export const SEARCH_GROUP_IDS = [
  'agents',
  'conversations',
  'tasks',
  'automations',
  'artifacts',
  'projects',
] as const;
export const SearchGroupIdSchema = z.enum(SEARCH_GROUP_IDS);

/**
 * `search.query` `scope` (L25 §3.1): a Core group, `channels` (conversations that are channels) or
 * `messages`. `commands` and `settings` are answered by the renderer only (§5.1 rule 1), so the
 * Core does not accept them. A scope whose kind is not indexed yet returns no groups.
 */
export const SearchScopeSchema = z.enum([...SEARCH_GROUP_IDS, 'channels', 'messages']);

/** Half-open `[start, end)` character range in `title` (the fuzzy scorer's `MatchRange`). */
export const MatchRangeSchema = z
  .tuple([z.number().int().min(0), z.number().int().min(1)])
  .refine(([start, end]) => start < end, 'range start must be before its end');

/** In-app route (L25 §5.6): starts with one `/`, never a URL with a scheme or host. */
export const InAppRouteSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^\/(?!\/)[^\s\\]*$/, 'expected an in-app route');

const SearchHitBase = {
  /** Unique within one response (`<kind>:<entityId>`); stable across keystrokes for list keys. */
  id: z.string().min(1).max(256),
  /** Display title as indexed (a name or a conversation title): data, not prose. */
  title: z.string().max(SEARCH_TITLE_MAX),
  /** Secondary line (role, agent or members); a key when the Core composes it (L00 §4.5). */
  subtitle: TextSchema.optional(),
  /** Highlight ranges in `title`, from the shared fuzzy scorer (`contracts/lib/fuzzy.ts`). */
  ranges: z.array(MatchRangeSchema).max(SEARCH_TITLE_MAX),
  snippet: z.string().max(512).optional(),
  snippetRanges: z.array(MatchRangeSchema).max(512).optional(),
  /** The entity's `updated_at`. */
  at: z.iso.datetime().optional(),
  href: InAppRouteSchema,
  /** Final score (§5.1 rule 5); only comparable within one response. */
  score: z.number().finite(),
};

/** L25 §3.1. Excerpt offsets are relative to the excerpt, independent of title offsets. */
export const SearchHitSchema = z.discriminatedUnion('kind', [
  z.object({ ...SearchHitBase, kind: z.literal('repo'), entityId: idSchema('rep') }),
  z.object({
    ...SearchHitBase,
    kind: z.literal('pull'),
    entityId: z
      .string()
      .max(64)
      .refine((id) => !!pullSearchTarget(id)),
  }),
  z.object({ ...SearchHitBase, kind: z.literal('artifact'), entityId: idSchema('art') }),
  z.object({ ...SearchHitBase, kind: z.literal('agent'), entityId: idSchema('agt') }),
  z.object({ ...SearchHitBase, kind: z.literal('conversation'), entityId: idSchema('cnv') }),
  z.object({ ...SearchHitBase, kind: z.literal('task'), entityId: idSchema('tsk') }),
  /** Routines are not indexed (L18 §3.4). */
  z.object({ ...SearchHitBase, kind: z.literal('automation'), entityId: idSchema('aut') }),
]);

export const SearchHitKindSchema = z.enum([
  'agent',
  'conversation',
  'artifact',
  'repo',
  'pull',
  'task',
  'automation',
]);

/** One result group: `total` counts every match, `items` the returned ones (≤ `limit`). */
export const SearchGroupSchema = z.object({
  id: SearchGroupIdSchema,
  total: z.number().int().min(0),
  items: z.array(SearchHitSchema).max(SEARCH_LIMIT_MAX),
});

/** `search.query` output: non-empty groups in `SEARCH_GROUP_IDS` order. */
export const SearchResultSchema = z.object({
  groups: z.array(SearchGroupSchema).max(SEARCH_GROUP_IDS.length),
});

/** `search.home`: rows that wait for the user, most urgent first (L25 §3.1). */
export const SEARCH_HOME_MAX = 4;
export const SearchHomeSchema = z.strictObject({
  needsYou: z.array(SearchHitSchema).max(SEARCH_HOME_MAX),
});

/** One message found inside a conversation. `ranges` index into `snippet`. */
export const MESSAGE_MATCH_MAX = 100;
export const MessageMatchSchema = z.strictObject({
  messageId: idSchema('msg'),
  snippet: z.string().max(512),
  ranges: z.array(MatchRangeSchema).max(512),
  at: z.iso.datetime(),
});

export type SearchHome = z.infer<typeof SearchHomeSchema>;
export type MessageMatch = z.infer<typeof MessageMatchSchema>;
export type SearchGroupId = z.infer<typeof SearchGroupIdSchema>;
export type SearchScope = z.infer<typeof SearchScopeSchema>;
export type MatchRange = z.infer<typeof MatchRangeSchema>;
export type SearchHit = z.infer<typeof SearchHitSchema>;
export type SearchHitKind = z.infer<typeof SearchHitKindSchema>;
export type SearchGroup = z.infer<typeof SearchGroupSchema>;
export type SearchResult = z.infer<typeof SearchResultSchema>;
