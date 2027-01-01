import * as z from 'zod';
import type { MatchRange } from '@koda/contracts/entities/search';
import type { ReadContext, ReadDefinition } from '../db';
import { titleMatch } from './title-match.ts';

/** The reads of quick search that run in a reader thread (L25 §5.1, L02 §5.3). */

/** Documents read for each kind and tier before the score, the newest first (R4508). */
const CANDIDATES = 500;
const BM25 = 'bm25(f.search_fts, 10.0, 1.0, 4.0, 0.0)';

const DOC_KINDS = [
  'agent',
  'conversation',
  'artifact',
  'repo',
  'pull',
  'task',
  'automation',
] as const;
export type GroupKind = (typeof DOC_KINDS)[number];

const Match = z.string().nullable();
/** FTS5 strings, which only `query-text.ts` writes: the words of the person are quoted in them. */
const PlanSchema = z.strictObject({
  text: z.string(),
  length: z.number(),
  kinds: z.array(
    z.strictObject({
      kind: z.enum(DOC_KINDS),
      /** Pull requests with this number: the end of their id. */
      number: Match,
      /** The task with this key, and the match that finds it. */
      key: z.strictObject({ value: z.string(), match: z.string() }).nullable(),
      title: Match,
      infix: Match,
      body: Match,
    }),
  ),
  messages: Match,
});
export type SearchPlan = z.infer<typeof PlanSchema>;

export interface DocRow {
  entity_id: string;
  parent_id: string | null;
  title: string;
  updated_at: number;
}

export interface Candidate {
  row: DocRow;
  tier: number | 'exact';
  ranges: MatchRange[];
}

export interface MessageRow {
  entity_id: string;
  parent_id: string;
  updated_at: number;
  title: string;
  rank: number;
}

export interface Candidates {
  kinds: { kind: GroupKind; found: Candidate[] }[];
  messages: MessageRow[];
}

type Extra = DocRow & { rank?: number; keywords?: string };

function ofOneKind(
  { conn, check }: ReadContext,
  plan: SearchPlan,
  { kind, number, key, title, infix, body }: SearchPlan['kinds'][number],
): Candidate[] {
  const found = new Map<string, Candidate>();
  const add = ({ entity_id, parent_id, title, updated_at }: Extra, rest: Omit<Candidate, 'row'>) =>
    found.set(entity_id, { row: { entity_id, parent_id, title, updated_at }, ...rest });
  const select = (from: 'search_fts' | 'search_titles_tri', match: string, extra = '') => {
    check();
    return conn
      .prepare(
        `select d.entity_id, d.parent_id, d.title, d.updated_at${extra} from ${from} f
         join search_docs d on d.rowid = f.rowid
         where f.${from} match ? and d.kind = ? and d.hidden = 0
         order by f.rowid desc limit ${CANDIDATES}`,
      )
      .all(match, kind) as Extra[];
  };

  if (number !== null) {
    const rows = conn
      .prepare(
        `select entity_id, parent_id, title, updated_at from search_docs
         where kind = 'pull' and hidden = 0 and entity_id glob ? order by updated_at desc, entity_id`,
      )
      .all(`*${number}`) as Extra[];
    for (const row of rows) add(row, { tier: 'exact', ranges: [] });
  }
  if (key !== null) {
    // The key is the first keyword of a task document, so a label that looks like one is not it.
    for (const row of select('search_fts', key.match, ', d.keywords'))
      if (row.keywords?.split(' ', 1)[0] === key.value) add(row, { tier: 'exact', ranges: [] });
  }
  // Title tier (rule 3): prefix tokens, plus trigram infix for 3+ characters; fuzzy re-score.
  const titles = [
    ...(title === null ? [] : select('search_fts', title)),
    ...(infix === null ? [] : select('search_titles_tri', infix)),
  ];
  for (const row of titles) {
    // Both indexes find most titles, and the match below is the slow part of a common word.
    if (found.has(row.entity_id)) continue;
    const match = titleMatch(plan.text, row.title, plan.length);
    if (match) add(row, { tier: match.score, ranges: match.ranges });
  }
  // Body tier (rule 4): bm25 over body and keywords, kept below any title hit of this query.
  for (const row of body === null ? [] : select('search_fts', body, `, ${BM25} as rank`)) {
    if (found.has(row.entity_id)) continue;
    const strength = Math.max(0, -(row.rank ?? 0));
    add(row, { tier: (plan.length * strength) / (1 + strength), ranges: [] });
  }
  return [...found.values()];
}

/** What the index finds for one query. Rights, order and snippets are the work of the Core. */
export const candidatesRead: ReadDefinition<SearchPlan, Candidates> = {
  name: 'search.candidates',
  input: PlanSchema,
  run(ctx, plan) {
    const holds = ctx.conn.prepare('select 1 from search_docs where kind = ? limit 1').pluck();
    const kinds = plan.kinds
      // Every query of a kind walks all documents of its words, so a kind without any is left out.
      .filter(({ kind }) => holds.get(kind) !== undefined)
      .map((kind) => ({ kind: kind.kind, found: ofOneKind(ctx, plan, kind) }));
    ctx.check();
    const messages =
      plan.messages === null
        ? []
        : (ctx.conn
            .prepare(
              `select d.entity_id, d.parent_id, d.updated_at, p.title, ${BM25} as rank
                 from search_fts f
                 join search_docs d on d.rowid = f.rowid
                 join search_docs p on p.kind = 'conversation' and p.entity_id = d.parent_id
                where f.search_fts match ? and d.kind = 'message' and d.hidden = 0 and p.hidden = 0
                order by f.rowid desc limit ${CANDIDATES}`,
            )
            .all(plan.messages) as MessageRow[]);
    return { kinds, messages };
  },
};

const PageSchema = z.strictObject({
  match: z.string(),
  conversationId: z.string(),
  /** The last row of the page before, or null for the best matches in any order of time. */
  after: z.tuple([z.number(), z.string()]).nullable(),
  limit: z.int().positive(),
});

export interface MessageBody {
  id: string;
  body: string;
  at: number;
}

/** Messages of one conversation: newest first after a place, or the best ones. */
export const messagesRead: ReadDefinition<z.infer<typeof PageSchema>, MessageBody[]> = {
  name: 'search.messages',
  input: PageSchema,
  run({ conn }, { match, conversationId, after, limit }) {
    const head = `select d.entity_id as id, d.body, d.updated_at as at from search_fts f
       join search_docs d on d.rowid = f.rowid
      where f.search_fts match ? and d.kind = 'message' and d.parent_id = ?`;
    const rows = after
      ? conn
          .prepare(
            `${head} and (d.updated_at, d.entity_id) < (?, ?)
             order by d.updated_at desc, d.entity_id desc limit ?`,
          )
          .all(match, conversationId, ...after, limit)
      : conn
          .prepare(`${head} order by bm25(f.search_fts, 10.0, 1.0, 4.0, 0.0) limit ?`)
          .all(match, conversationId, limit);
    return rows as MessageBody[];
  },
};

export const SEARCH_READS = [candidatesRead, messagesRead];
