import { createHash } from 'node:crypto';
import { KodaError } from '../kernel';
import type { EmbeddingDeps, InputMode } from './runtime-ports';
import { findSpace, type Space } from './spaces';
import { normalize } from './vector-tables';
import type { Retrieval } from './embedding-ports';
import { hasCandidate, rank, RankInput, type RankRequest } from './ranking';

export function digest(values: readonly (string | number)[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
export async function embed(
  d: EmbeddingDeps,
  s: Space,
  texts: string[],
  mode: InputMode,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const rows = s.providerId
    ? await d.provider.embed({
        providerId: s.providerId,
        model: s.model,
        revision: s.modelRevision,
        texts,
        mode,
        signal,
      })
    : await d.local.embed(texts, mode, signal);
  signal.throwIfAborted();
  if (rows.length !== texts.length) throw new KodaError('embedding.unavailable');
  return rows.map((v) => normalize(v, s.dimensions));
}
export function retrieval(d: EmbeddingDeps, active: () => Space | undefined, stop: AbortSignal) {
  const cache = new Map<string, Float32Array<ArrayBuffer>>();
  async function queryVector(
    s: Space,
    query: string,
    run: string | undefined,
    signal: AbortSignal,
  ) {
    const key = digest([s.id, query, run ?? '']);
    const hit = run && cache.get(key);
    if (hit) return hit;
    const [vector] = await embed(d, s, [query], 'query', signal);
    if (!vector) throw new KodaError('embedding.unavailable');
    if (run) {
      if (cache.size >= 128) cache.delete(cache.keys().next().value ?? '');
      cache.set(key, vector);
    }
    return vector;
  }
  function search(input: RankRequest, signal: AbortSignal) {
    signal.throwIfAborted();
    return d.local.rank ? d.local.rank(input, signal) : rank(d.db.conn, input);
  }
  return async ({ signal: caller, runId, requireVector, ...request }: Retrieval) => {
    const input = RankInput.omit({ vector: true }).parse(request);
    const signal = caller ? AbortSignal.any([caller, stop]) : stop;
    signal.throwIfAborted();
    const s = active();
    if (requireVector && !s) return [];
    if (!hasCandidate(d.db.conn, input, requireVector ? s?.id : undefined)) return [];
    if (s) {
      try {
        const embedding = await queryVector(s, input.query, runId, signal);
        signal.throwIfAborted();
        if (findSpace(d.db.conn, 'active')?.id === s.id)
          return await search(
            {
              ...input,
              vector: { id: s.id, embedding, floor: s.recallFloor, isolated: s.vectorOnlyFloor },
            },
            signal,
          );
      } catch {
        signal.throwIfAborted();
      }
    }
    return requireVector ? [] : search(input, signal);
  };
}
