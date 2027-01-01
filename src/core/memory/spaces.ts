import * as z from 'zod';
import {
  EmbeddingSpaceInfoSchema,
  type EmbeddingSpaceInfo,
  type EmbeddingStatus,
  type PausedEstimate,
} from '@koda/contracts/entities/memory';
import { publishEvent, vectorAvailable, type WriteTx } from '../db';
import { retainedVectorBytes } from '../storage';
import { KodaError } from '../kernel';
import { LOCAL_MODEL, MODEL_REVISION } from './models';
import type { EmbeddingDeps } from './runtime-ports';
import {
  corpora,
  createTables,
  Dimensions,
  dropTables,
  partition,
  table,
  type Connection,
} from './vector-tables';
import type { Corpus } from './embedding-ports';

export type Choice = { kind: 'local' } | { kind: 'provider'; providerId: string; model: string };
const floor = z.number().min(-1).max(1);
const Profile = z
  .strictObject({
    revision: z.string().min(1).max(512),
    dimensions: Dimensions,
    recallFloor: floor,
    vectorOnlyFloor: floor,
  })
  .refine((p) => p.recallFloor <= p.vectorOnlyFloor);
export const localProfile = {
  revision: MODEL_REVISION,
  dimensions: 384,
  recallFloor: 0.35,
  vectorOnlyFloor: 0.5,
};
export const day = 86400000;
export const threshold = 1000000;
export const consent = 'memory.embeddingDownloadAccepted';
export type Space = Omit<EmbeddingSpaceInfo, 'download' | 'providerId' | 'paused'> & {
  providerId: string | null;
  recallFloor: number;
  vectorOnlyFloor: number;
  retiredAt: number | null;
  reason: PausedEstimate['reason'] | null;
  tokens: number;
  costMicro: number | null;
};
export function spaces(conn: Connection) {
  return conn
    .prepare(
      `SELECT id,kind,provider_id providerId,model,model_revision modelRevision,
 dimensions,recall_floor recallFloor,vector_only_floor vectorOnlyFloor,state,retired_at retiredAt,
 paused_reason reason,coalesce(estimated_tokens,0) tokens,estimated_cost_micro costMicro FROM embedding_spaces`,
    )
    .all() as Space[];
}
export function findSpace(conn: Connection, state: 'active' | 'building') {
  return spaces(conn).find((s) => s.state === state);
}
export function describe(s: Space, download: EmbeddingStatus['download']) {
  return EmbeddingSpaceInfoSchema.parse({
    id: s.id,
    kind: s.kind,
    model: s.model,
    modelRevision: s.modelRevision,
    dimensions: s.dimensions,
    state: s.state,
    download,
    ...(s.providerId ? { providerId: s.providerId } : {}),
    ...(s.reason ? { paused: { reason: s.reason, tokens: s.tokens, costMicro: s.costMicro } } : {}),
  });
}
export function notify(d: EmbeddingDeps, tx: WriteTx) {
  return d.feed.append(tx, [{ topic: 'memory', entityId: null, op: 'upsert' }]);
}
export function retire(d: EmbeddingDeps, tx: WriteTx) {
  tx.conn
    .prepare("UPDATE embedding_spaces SET state='retired',retired_at=? WHERE state='active'")
    .run(d.clock.now());
}
export function removeRows(
  d: EmbeddingDeps,
  tx: WriteTx,
  s: Space,
  corpus: Corpus,
  seqs?: readonly number[],
) {
  const name = table(corpus, s.id),
    key = partition(corpus);
  const filter = seqs ? 'WHERE rowid IN (SELECT value FROM json_each(?))' : '';
  const args = seqs ? [JSON.stringify(seqs)] : [];
  const owners = tx.conn
    .prepare(`SELECT ${key} owner,count(*) n FROM ${name} ${filter} GROUP BY ${key}`)
    .all(...args) as { owner: string; n: number }[];
  if (seqs) tx.conn.prepare(`DELETE FROM ${name} ${filter}`).run(...args);
  for (const { owner, n } of owners)
    if (owner !== 'ws') d.quota.applyDelta(tx, owner, { [corpus]: -n * s.dimensions * 4 });
}
export function drop(d: EmbeddingDeps, tx: WriteTx, s: Space) {
  for (const corpus of corpora) removeRows(d, tx, s, corpus);
  dropTables(tx.conn, s.id);
  tx.conn.prepare('DELETE FROM embedding_spaces WHERE id=?').run(s.id);
}
/**
 * The bytes of an agent's vectors in every space. A count on the index itself reads each vector, 150
 * MB for 100,000 passages and once per agent. Its block table holds a bit for each live vector, so
 * the blocks of the agent are enough (R5513).
 */
export function vectorBytes(conn: Connection, agentId: string, available = vectorAvailable(conn)) {
  if (!available) return retainedVectorBytes(conn, agentId);
  const bytes = { memory: 0, knowledge: 0 };
  for (const s of spaces(conn))
    for (const corpus of corpora) {
      const blocks = conn
        .prepare<[string], Buffer>(
          `SELECT validity FROM ${table(corpus, s.id)}_chunks WHERE partition00=?`,
        )
        .pluck()
        .iterate(agentId);
      let live = 0;
      for (const block of blocks) for (let byte of block) for (; byte; byte &= byte - 1) live += 1;
      bytes[corpus] += live * s.dimensions * 4;
    }
  return bytes;
}
export function pause(
  d: EmbeddingDeps,
  tx: WriteTx,
  id: Space['id'],
  reason: PausedEstimate['reason'],
) {
  tx.conn
    .prepare("UPDATE embedding_spaces SET paused_reason=? WHERE id=? AND state='building'")
    .run(reason, id);
  publishEvent(d, tx, 'embedding.space_paused', 'system', { spaceId: id, reason });
}
/** The tokens and the price of a new space. */
export interface Quote {
  tokens: number;
  costMicro: number | null;
}
const FREE: Quote = { tokens: 0, costMicro: 0 };
export function candidate(d: EmbeddingDeps, choice: Choice) {
  const providerId = choice.kind === 'provider' ? choice.providerId : null;
  const model = choice.kind === 'provider' ? choice.model : LOCAL_MODEL;
  const result = Profile.safeParse(
    providerId ? d.provider.profile(providerId, model) : localProfile,
  );
  if (!result.success) throw new KodaError('embedding.model_unsupported');
  return { providerId, model, ...result.data };
}
/** The spaces of today, and the one of them that already is what the choice asks for. */
function present(d: EmbeddingDeps, choice: Choice) {
  const { conn } = d.db;
  const p = candidate(d, choice);
  const same = (s: Space | undefined) =>
    s?.providerId === p.providerId &&
    s.model === p.model &&
    s.modelRevision === p.revision &&
    s.dimensions === p.dimensions;
  const building = findSpace(conn, 'building');
  const active = findSpace(conn, 'active');
  return { p, building, going: same(building), keep: same(active) ? active : undefined };
}
export function kept(d: EmbeddingDeps, choice: Choice): boolean {
  const { going, keep } = present(d, choice);
  return going || keep !== undefined;
}
/**
 * The quote comes from `quoteBuild` before this call, because reading and counting every passage
 * takes long. This part is synchronous, so the decision and the replacement see the same spaces.
 */
export function planBuild(
  d: EmbeddingDeps,
  choice: Choice,
  confirmation: 'ask' | 'automatic' | 'confirmed',
  quote: Quote = FREE,
): (tx: WriteTx) => Space {
  const { conn } = d.db;
  const { p, building, going, keep } = present(d, choice);
  if (building && going) return () => building;
  const { tokens, costMicro } = keep ? FREE : quote;
  const confirm = tokens > threshold && confirmation !== 'confirmed';
  if (confirm && confirmation === 'ask')
    throw new KodaError('embedding.confirm_required', {
      params: { tokens, costMicro: costMicro ?? 'unknown' },
    });
  return (tx) => {
    if (building) drop(d, tx, building);
    if (keep) return keep;
    const id = d.ids.next('ems');
    createTables(conn, id, p.dimensions);
    conn
      .prepare(
        `INSERT INTO embedding_spaces(id,kind,provider_id,model,model_revision,dimensions,recall_floor,vector_only_floor,state,estimated_tokens,estimated_cost_micro,created_at)
 VALUES(?,?,?,?,?,?,?,?,'building',?,?,?)`,
      )
      .run(
        id,
        choice.kind,
        p.providerId,
        p.model,
        p.revision,
        p.dimensions,
        p.recallFloor,
        p.vectorOnlyFloor,
        tokens,
        costMicro,
        d.clock.now(),
      );
    publishEvent(d, tx, 'embedding.space_building', 'system', { spaceId: id });
    if (confirm) pause(d, tx, id, 'confirm');
    return findSpace(conn, 'building')!;
  };
}
