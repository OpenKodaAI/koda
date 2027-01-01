import * as z from 'zod';
import { PausedEstimateSchema, type PausedEstimate } from '@koda/contracts/entities/memory';
import { Sha256Schema } from '@koda/contracts/entities/uploads';
import type { WriteTx } from '../db';
import { digest } from './digest';
import { KodaError } from '../kernel';
import type { KnowledgeDeps } from './ports';

const prefix = (id: string) => 'knowledge-consent:' + id + ':';
const decision = (id: string) => prefix(id) + 'decision';
const mode = (id: string) => prefix(id) + 'force';
const offer = (id: string) => prefix(id) + 'offer';
const grant = (id: string, estimateId: string) => prefix(id) + estimateId;
const embeddingGrant = (id: string) => prefix(id) + 'embedding';

function decisionId(d: KnowledgeDeps, id: string) {
  return Sha256Schema.safeParse(d.meta.get(decision(id))).data;
}

function issueDecision(d: KnowledgeDeps, tx: WriteTx, id: string) {
  d.meta.set(tx, decision(id), digest(id + ':' + d.ids.ulid()));
}

const readerScope = z.enum(['images', 'audio', 'media']);
const readingMode = z.union([z.boolean(), readerScope]);
export type ReadingMode = z.infer<typeof readingMode>;

export function jobMode(payload: Record<string, unknown>): ReadingMode {
  if (payload.force !== true) return false;
  if (payload.reader === undefined) return true;
  return readerScope.safeParse(payload.reader).data ?? false;
}
export function rememberMode(d: KnowledgeDeps, tx: WriteTx, id: string, force: ReadingMode) {
  d.meta.set(tx, mode(id), force);
}

export function forced(d: KnowledgeDeps, id: string) {
  const saved = d.meta.get(mode(id));
  if (saved !== undefined) return readingMode.safeParse(saved).data ?? false;
  // Old profiles only kept the mode on the job. An expired job cannot authorize a full reread.
  const prior = d.db.conn
    .prepare(
      `SELECT j.payload FROM jobs j JOIN knowledge_items i ON i.id=?
    WHERE j.dedup_key=? AND j.kind IN ('knowledge.sync','knowledge.ingest')
    AND (j.status IN ('queued','leased') OR j.finished_at >= i.updated_at)
    AND json_extract(j.payload,'$.itemId')=i.id AND j.created_at>=coalesce(i.last_synced_at,i.added_at)
    ORDER BY j.created_at DESC,j.rowid DESC LIMIT 1`,
    )
    .pluck()
    .get(id, 'knowledge:' + id);
  if (typeof prior !== 'string') return false;
  const payload = z.looseObject({}).safeParse(JSON.parse(prior));
  return payload.success ? jobMode(payload.data) : false;
}

export function recoverDecisions(d: KnowledgeDeps) {
  // Detached copies and older profiles have no local decision to echo.
  const paused = d.db.conn
    .prepare("SELECT id FROM knowledge_items WHERE status='paused'")
    .pluck()
    .all() as string[];
  for (const id of paused) {
    const current = decisionId(d, id);
    const saved = d.meta.get(mode(id));
    const available = readingMode.safeParse(saved).success;
    if (current && available) continue;
    d.db.write((tx) => {
      if (!current) issueDecision(d, tx, id);
      if (!available) rememberMode(d, tx, id, forced(d, id));
    });
  }
}

function storedOffer(d: KnowledgeDeps, id: string) {
  const result = PausedEstimateSchema.safeParse(d.meta.get(offer(id)));
  return result.success ? result.data : undefined;
}

export function quote(d: KnowledgeDeps, id: string) {
  // The private work fingerprint can repeat. The public decision must never repeat.
  return { ...storedOffer(d, id), estimateId: decisionId(d, id) };
}

export function rememberPause(
  d: KnowledgeDeps,
  tx: WriteTx,
  id: string,
  estimate: PausedEstimate,
  remainder?: string,
) {
  if (!readingMode.safeParse(d.meta.get(mode(id))).success) rememberMode(d, tx, id, forced(d, id));
  issueDecision(d, tx, id);
  const { reason, tokens, costMicro, modelId, purpose, estimateId } = estimate;
  d.meta.set(tx, offer(id), {
    reason,
    tokens,
    costMicro,
    ...(modelId ? { modelId } : {}),
    ...(purpose ? { purpose } : {}),
    ...(estimateId ? { estimateId } : {}),
    ...(estimate.pages !== undefined ? { pages: estimate.pages } : {}),
    ...(estimate.durationMs !== undefined ? { durationMs: estimate.durationMs } : {}),
  });
  // Only an already approved embedding plan can yield an approved remainder.
  if (estimate.purpose === 'embedding') d.meta.set(tx, embeddingGrant(id), remainder ?? null);
}

export function acceptQuote(
  d: KnowledgeDeps,
  tx: WriteTx,
  id: string,
  estimateId: string | undefined,
  held: boolean,
) {
  if (!estimateId || decisionId(d, id) !== estimateId) throw new KodaError('knowledge.not_paused');
  const current = storedOffer(d, id);
  if (held && current?.purpose === 'embedding') throw new KodaError('vault.locked');
  const fingerprint = current?.estimateId;
  if (fingerprint && current?.reason === 'confirm') {
    if (current.purpose === 'embedding') d.meta.set(tx, embeddingGrant(id), fingerprint);
    if (current.purpose === 'ocr') d.meta.set(tx, grant(id, fingerprint), true);
  }
  tx.conn.prepare('DELETE FROM kernel_meta WHERE key IN (?,?)').run(offer(id), decision(id));
}

export function approvedEmbedding(d: KnowledgeDeps, id: string, estimateId: string) {
  return d.meta.get(embeddingGrant(id)) === estimateId;
}

export function approvedScan(d: KnowledgeDeps, id: string, estimateId: string) {
  return d.meta.get(grant(id, estimateId)) === true;
}

export function clearConsent(conn: WriteTx['conn'], id: string) {
  conn.prepare('DELETE FROM kernel_meta WHERE key GLOB ?').run(prefix(id) + '*');
}
