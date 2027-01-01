import { KodaError } from '../kernel';
import { wrapUntrusted, envelopeId } from '../tools';
import type { Embeddings } from '../memory';
import type { KnowledgeDeps, KnowledgeModule, KnowledgeQuery } from './ports';
import { select, type Snippet, type KnowledgeCopy } from './copy';

type Reads = Pick<KnowledgeDeps, 'db' | 'estimateTokens' | 'taint' | 'random' | 'redactor'> & {
  embeddings: Pick<Embeddings, 'retrieve'>;
};
type Hit = Snippet & { score: number };
type Sources = NonNullable<ReturnType<KnowledgeModule['citations']>>;
type RecordRef = { source: Sources['sources'][number]; doc: number; score: number };
interface Turn {
  calls: number;
  refs: Map<number, RecordRef>;
}
function source(r: Hit, ref: string, title: string): RecordRef {
  let url = 'koda://knowledge/' + r.item + '?doc=' + r.doc + '&chunk=' + r.seq,
    site = 'Koda';
  if (r.url && r.url.length <= 2048 && URL.canParse(r.url)) {
    const parsed = new URL(r.url);
    if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password) {
      url = r.url;
      site = parsed.hostname.slice(0, 200);
    }
  }
  return {
    source: { url, site, title: title.slice(0, 500), ref, ...(r.brand ? { brand: r.brand } : {}) },
    doc: r.doc,
    score: r.score,
  };
}
function group(rows: Hit[], max: number) {
  const groups: Hit[][] = [];
  const previous = new Map<number, Hit[]>();
  let count = 0;
  for (const row of rows) {
    if (count >= max) break;
    const first = previous.get(row.doc);
    if (first) {
      if (first.length !== 1) continue;
      if (Math.abs(first[0]!.ord - row.ord) === 1) first.push(row);
      else {
        groups.push([row]);
        previous.set(row.doc, []);
      }
    } else {
      const hit = [row];
      previous.set(row.doc, hit);
      groups.push(hit);
    }
    count++;
  }
  return groups;
}
function query(d: Reads, text: string) {
  let lo = 0,
    hi = Math.min(text.length, 100000);
  while (lo < hi) {
    const mid = Math.ceil((hi + lo) / 2);
    if (d.estimateTokens(text.slice(0, mid)) <= 512) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo);
}
export function reader(d: Reads, fresh?: (agentId: string) => Promise<void>) {
  const turns = new Map<string, Turn>();
  function facts(runId: string) {
    const row = d.db.conn
      .prepare(
        'SELECT agent_id,session_id,instruction_source,external_knowledge,knowledge_auto_inject FROM runs r JOIN agents a ON a.id=r.agent_id WHERE r.id=?',
      )
      .get(runId) as
      | {
          agent_id: string;
          session_id: string;
          instruction_source: string;
          external_knowledge: number;
          knowledge_auto_inject: number;
        }
      | undefined;
    if (!row) throw new KodaError('run.not_found');
    return row;
  }
  function allowed(q: KnowledgeQuery) {
    const r = facts(q.runId);
    if (r.agent_id !== q.agentId) throw new KodaError('rpc.forbidden');
    if ((q.external || r.instruction_source === 'external') && !r.external_knowledge) return;
    if (q.mode === 'auto' && !r.knowledge_auto_inject) return;
    return r;
  }
  async function dispatch(q: KnowledgeQuery, copy?: KnowledgeCopy) {
    const nothing = { snippets: [], tainted: false };
    if (!allowed(q) || !q.query.trim()) return nothing;
    const turn = turns.get(q.runId) ?? { refs: new Map<number, RecordRef>(), calls: 0 };
    turns.set(q.runId, turn);
    const auto = q.mode === 'auto';
    if (!auto && ++turn.calls > 20) throw new KodaError('knowledge.limit_reached');
    if (auto && !copy) await fresh?.(q.agentId);
    const request = {
      agentId: q.agentId,
      mode: q.mode,
      query: auto ? query(d, q.query) : q.query,
      limit: 100,
      corpus: 'knowledge' as const,
      ...(q.itemIds ? { itemIds: [...q.itemIds] } : {}),
    };
    let hits: Hit[];
    if (copy) hits = copy.search(request);
    else {
      const matches = await d.embeddings.retrieve({
        ...request,
        runId: q.runId,
        ...(q.signal ? { signal: q.signal } : {}),
      });
      const get = d.db.conn.prepare(select + ' AND c.id=?');
      hits = matches.flatMap((match) => {
        const r = get.get(q.agentId, match.seq) as Snippet | undefined;
        return r && (!q.itemIds || q.itemIds.includes(r.item))
          ? [{ ...r, score: match.score }]
          : [];
      });
    }
    q.signal?.throwIfAborted();
    const run = allowed(q);
    if (!run) return nothing;
    let budget = auto ? 4000 : Infinity,
      tainted = false;
    const snippets = [];
    for (const pack of group(hits, Math.min(auto ? 6 : 20, q.limit))) {
      const r = pack[0]!;
      const existing = turn.refs.get(r.seq);
      const ref = existing?.source.ref ?? 'k' + (turn.refs.size + 1);
      const clean = (s: string) => d.redactor.redact(s).text;
      const title = clean(r.title),
        headingPath = clean(r.heading),
        location = clean(r.location);
      const text = wrapUntrusted(
        [title, headingPath, ...pack.sort((a, b) => a.ord - b.ord).map((v) => clean(v.text))].join(
          '\n',
        ),
        { source: 'knowledge', id: envelopeId(d.random), origin: ref },
      );
      const cost = d.estimateTokens(text);
      if (cost > budget) continue;
      budget -= cost;
      tainted ||= !!r.tainted;
      const entry = existing ?? source(r, ref, title);
      entry.score = Math.max(entry.score, r.score);
      turn.refs.set(r.seq, entry);
      snippets.push({
        itemId: r.item,
        docId: String(r.doc),
        chunk: r.seq,
        ref,
        title,
        headingPath,
        text,
        location,
        score: r.score,
        url: entry.source.url,
      });
    }
    if (snippets.length)
      d.db.write((tx) =>
        d.taint.raise(run.session_id, tainted ? 'tainted' : 'exposed', 'knowledge', tx),
      );
    return { snippets, tainted };
  }
  /** What the model gets, and how far it taints the session (L09 §5.15). */
  async function search(q: Omit<KnowledgeQuery, 'mode'>, copy?: KnowledgeCopy) {
    const { snippets, tainted } = await dispatch({ ...q, mode: 'search' }, copy);
    return {
      snippets: snippets.map(({ itemId, ref, title, location, headingPath, text, score }) => ({
        item_id: itemId,
        ref,
        title,
        location,
        heading_path: headingPath,
        text,
        score,
      })),
      tainted,
    };
  }
  return {
    available(runId: string) {
      const r = facts(runId);
      return r.instruction_source !== 'external' || !!r.external_knowledge;
    },
    retrieve: async (q: KnowledgeQuery) => (await dispatch(q)).snippets,
    /** At the start of a run, with what it does to the session of the run. */
    begin: (q: Omit<KnowledgeQuery, 'mode'>, copy?: KnowledgeCopy) =>
      dispatch({ ...q, mode: 'auto' }, copy),
    search,
    citations(runId: string, answer: string): Sources | null {
      const turn = turns.get(runId);
      if (!turn) return null;
      const cited = new Set(Array.from(answer.matchAll(/\[(k\d+)\]/g), (m) => m[1]));
      const selected = new Map<number, RecordRef['source']>();
      for (const { source, doc } of [...turn.refs.values()].sort((a, b) => b.score - a.score)) {
        if (cited.size && !cited.has(source.ref)) continue;
        if (!selected.has(doc)) selected.set(doc, source);
        if (selected.size === 8) break;
      }
      return selected.size ? { type: 'sources', sources: [...selected.values()] } : null;
    },
    finishRun(runId: string) {
      turns.delete(runId);
    },
  };
}
