import type {
  MatchRange,
  SearchGroup,
  SearchGroupId,
  SearchHit,
  SearchHitKind,
  SearchResult,
} from '@koda/contracts/entities/search';
import { isPullQuery, pullSearchTarget } from '@koda/contracts/lib/pull-query';
import { rawText } from '@koda/contracts/text';
import { snippetOf } from './snippet';
import { isId } from '@koda/contracts/ids';
import { toIso } from '../kernel';
import type { Db } from '../db';
import { MESSAGE_WEIGHT, messageHits, type FoldedHit } from './message-hits';
import type { IndexReader, SearchDocKind, SearchQueryInput } from './ports';
import {
  RENDERER_ONLY,
  ftsString,
  ofKind,
  prefixQuery,
  queryLength,
  readQuery,
  trigramQuery,
  type ReadQuery,
} from './query-text';
import { candidatesRead, type DocRow, type GroupKind, type SearchPlan } from './reads';
import { exactTaskKey } from './task-key';

/**
 * `search.query` ranking (L25 §5.1) over the indexed kinds; message hits fold into the
 * conversations group (`message-hits.ts`). Reads only `search_docs` and its FTS tables.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const EXACT = 1000;
const SCOPED_DEFAULT = 50;
const UNSCOPED_DEFAULT = 5;

/** Rule 5 kind weights. */
const WEIGHT: Record<SearchDocKind, number> = {
  agent: 1.2,
  conversation: 1.0,
  message: MESSAGE_WEIGHT,
  artifact: 0.9,
  repo: 0.9,
  pull: 0.9,
  task: 1.1,
  automation: 1.0,
};

interface Group {
  id: SearchGroupId;
  kinds: GroupKind[];
}
const GROUPS: readonly Group[] = [
  { id: 'agents', kinds: ['agent'] },
  { id: 'conversations', kinds: ['conversation'] },
  { id: 'tasks', kinds: ['task'] },
  { id: 'automations', kinds: ['automation'] },
  { id: 'artifacts', kinds: ['artifact'] },
  { id: 'projects', kinds: ['repo', 'pull'] },
];

const HREF: Record<GroupKind, (id: string, parent: string | null) => string> = {
  repo: (id) => '/code/' + id,
  pull: (id, parent) => '/code/' + parent + '/pulls/' + id.split('#')[1],
  artifact: (id, parent) => `/agents/${parent}?artifact=${id}`,
  agent: (id) => `/agents/${id}`,
  task: (id) => `/tasks/${id}`,
  automation: (id) => `/automations/${id}`,
  conversation: (id) => `/chat/${id}`,
};

/** Rule 5 recency: 1.0 for the last 7 days, then linear down to 0.6 at 365 days and beyond. */
export function recency(updatedAt: number, now: number): number {
  const days = Math.max(0, (now - updatedAt) / DAY_MS);
  if (days <= 7) return 1;
  if (days >= 365) return 0.6;
  return 1 - (0.4 * (days - 7)) / (365 - 7);
}

function wantedGroups(scope: ReadQuery['scope']): Group[] {
  if (scope === undefined) return [...GROUPS];
  if (scope === 'channels' || scope === 'messages') {
    return GROUPS.filter((group) => group.id === 'conversations');
  }
  return GROUPS.filter((group) => group.id === scope);
}

/** The words of the person as the matches that the reader thread runs. */
function planOf(read: ReadQuery, groups: readonly Group[]): SearchPlan {
  const { text } = read;
  const key = exactTaskKey(text);
  // `messages` never lists a conversation by its own words.
  const kinds = read.scope === 'messages' ? [] : groups.flatMap((group) => group.kinds);
  const [title, infix] = [prefixQuery(text, ['title']), trigramQuery(text)];
  const body = prefixQuery(text, ['body', 'keywords']);
  const message = prefixQuery(text, ['body']);
  const within = (kind: SearchDocKind, match: string | null) => match && ofKind(kind, match);
  return {
    text,
    length: queryLength(text),
    kinds: kinds.map((kind) => ({
      kind,
      number: kind === 'pull' && isPullQuery(text) ? text : null,
      key:
        kind === 'task' && key !== undefined
          ? { value: key, match: ofKind(kind, `{keywords} : ${ftsString(key)}`) }
          : null,
      title: within(kind, title),
      infix: within(kind, infix),
      body: within(kind, body),
    })),
    messages: groups.some((group) => group.id === 'conversations')
      ? within('message', message)
      : null,
  };
}

export interface QueryPorts {
  db: Db;
  read: IndexReader;
  now: number;
  signal?: AbortSignal | undefined;
}

export async function runQuery(
  { db, read: readIndex, now, signal }: QueryPorts,
  input: SearchQueryInput,
  visible: (kind: SearchHitKind, id: string) => boolean,
): Promise<SearchResult> {
  const read = readQuery(input.q, input.scope);
  if (read.scope === RENDERER_ONLY || read.text === '') return { groups: [] };
  const limit = input.limit ?? (read.scope === undefined ? UNSCOPED_DEFAULT : SCOPED_DEFAULT);
  const wanted = wantedGroups(read.scope);
  const plan = planOf(read, wanted);
  const { kinds, messages } = await readIndex(candidatesRead, plan, signal);

  const groups: SearchGroup[] = [];
  for (const group of wanted) {
    const merged = new Map<string, FoldedHit>();
    for (const { kind, found } of kinds.filter((entry) => group.kinds.includes(entry.kind)))
      for (const { row, tier, ranges } of found) {
        const own = toHit(kind, row, ranges, tier, now);
        if (own) merged.set(own.hit.id, own);
      }
    const folded =
      group.id === 'conversations'
        ? messageHits(messages, { qlen: plan.length, now, recency })
        : new Map<string, FoldedHit>();
    for (const message of folded.values()) {
      const known = merged.get(message.hit.id);
      if (!known || known.hit.score < message.hit.score) merged.set(message.hit.id, message);
    }
    // The rights are the ones of now, not of the moment of the read.
    const hits = [...merged.values()]
      .filter(({ hit }) => read.scope !== 'channels' || hit.title.startsWith('#'))
      .filter(({ hit }) => visible(hit.kind, hit.entityId))
      .sort((a, b) => b.hit.score - a.hit.score || b.at - a.at || a.hit.id.localeCompare(b.hit.id));
    if (hits.length > 0)
      groups.push({
        id: group.id,
        total: hits.length,
        items: hits.slice(0, limit).map((entry) => withSnippet(db, entry, read.text)),
      });
  }
  return { groups };
}

// Read bodies only for the visible page, after folding and ranking (L25 §8).
function withSnippet(db: Db, { hit, messageId }: FoldedHit, query: string): SearchHit {
  if (!messageId && (hit.kind === 'agent' || hit.kind === 'conversation' || hit.kind === 'repo'))
    return hit;
  const body = db.conn
    .prepare('select body from search_docs where kind=? and entity_id=?')
    .pluck()
    .get(messageId ? 'message' : hit.kind, messageId ?? hit.entityId) as string | undefined;
  if (!body) return hit;
  const { snippet, ranges: snippetRanges } = snippetOf(body, query);
  if (messageId) return { ...hit, snippet, snippetRanges, subtitle: rawText(snippet) };
  return snippetRanges.length ? { ...hit, snippet, snippetRanges } : hit;
}

function toHit(
  kind: GroupKind,
  row: DocRow,
  ranges: MatchRange[],
  tier: number | 'exact',
  now: number,
): { hit: SearchHit; at: number } | null {
  const base = {
    id: `${kind}:${row.entity_id}`,
    title: row.title,
    ranges,
    at: toIso(row.updated_at),
    href: HREF[kind](row.entity_id, row.parent_id),
    score: tier === 'exact' ? EXACT : tier * WEIGHT[kind] * recency(row.updated_at, now),
  };
  const id = row.entity_id;
  // A row whose id does not carry its kind's prefix is not served (the index is data, L25 §7).
  if (kind === 'repo')
    return isId('rep', id) ? { hit: { ...base, kind, entityId: id }, at: row.updated_at } : null;
  if (kind === 'pull') {
    const target = pullSearchTarget(id);
    return target && target.repoId === row.parent_id
      ? { hit: { ...base, kind, entityId: id }, at: row.updated_at }
      : null;
  }
  if (kind === 'artifact') {
    return isId('art', id) && row.parent_id && isId('agt', row.parent_id)
      ? { hit: { ...base, kind, entityId: id }, at: row.updated_at }
      : null;
  }
  if (kind === 'agent') {
    return isId('agt', id) ? { hit: { ...base, kind, entityId: id }, at: row.updated_at } : null;
  }
  if (kind === 'task')
    return isId('tsk', id) ? { hit: { ...base, kind, entityId: id }, at: row.updated_at } : null;
  if (kind === 'automation')
    return isId('aut', id) ? { hit: { ...base, kind, entityId: id }, at: row.updated_at } : null;
  return isId('cnv', id) ? { hit: { ...base, kind, entityId: id }, at: row.updated_at } : null;
}
