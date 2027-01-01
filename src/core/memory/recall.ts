import * as z from 'zod';
import {
  MemoryKindSchema,
  MemoryScopeSchema,
  type MemoryEntry,
} from '@koda/contracts/entities/memory';
import { wrapUntrusted, envelopeId } from '../tools';
import { KodaError } from '../kernel';
import type { MemoryDeps } from './ports';
import { agent, view, type Row } from './rows';
import { runFacts } from './run';
import type { Retrieval } from './embedding-ports';

export const Search = z.strictObject({
  query: z.string().min(1).max(4000),
  kind: MemoryKindSchema.optional(),
  scope: MemoryScopeSchema.optional(),
  limit: z.int().min(1).max(20).default(8),
});
type Read = { runId: string; signal?: AbortSignal };
type Visibility = 'none' | 'pinned' | 'private' | 'all';
interface Budget {
  count: number;
  tokens: number;
}
function visibility(d: MemoryDeps, agentId: string, ctx?: Read): Visibility {
  const run = ctx ? runFacts(d, ctx.runId) : null;
  if (run && run.agentId !== agentId) throw new KodaError('rpc.forbidden');
  const owner = run?.owner ?? agent(d.db.conn, agentId);
  if (!owner.memory_enabled) return 'none';
  if (!run?.external) return 'all';
  return owner.external_memory === 'off'
    ? 'none'
    : owner.external_memory === 'pinned'
      ? 'pinned'
      : 'private';
}
export function entryTokens(
  d: Pick<MemoryDeps, 'estimateTokens'>,
  entry: Pick<MemoryEntry, 'title' | 'content' | 'kind'>,
) {
  return d.estimateTokens(`- [${entry.kind}] ${entry.title}: ${entry.content}`);
}
export function truncate(d: Pick<MemoryDeps, 'estimateTokens'>, text: string) {
  let lo = 0,
    hi = Math.min(text.length, 100000);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (d.estimateTokens(text.slice(0, mid)) <= 512) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo);
}
export function memoryReader(d: MemoryDeps) {
  const used = new Map<string, Map<number, number>>();
  function consume(rows: Row[], ctx: Read | undefined, cap: number, dropped: Budget) {
    const accepted: MemoryEntry[] = [];
    const ids: number[] = [];
    let taints = false;
    for (const row of rows) {
      const entry = view(row);
      const untrusted = entry.tainted && entry.reviewedAt === null;
      if (untrusted) {
        entry.content = wrapUntrusted(entry.title + ': ' + entry.content, {
          source: 'memory',
          origin: row.id,
          id: envelopeId(d.random),
        });
        entry.title = row.id;
      }
      const tokens = entryTokens(d, entry);
      if (tokens > cap) {
        dropped.count++;
        dropped.tokens += tokens;
        continue;
      }
      cap -= tokens;
      accepted.push(entry);
      ids.push(row.seq);
      taints ||= untrusted;
    }
    if (ctx && ids.length) {
      const run = runFacts(d, ctx.runId);
      if (taints) d.db.write((tx) => d.taint.raise(run.sessionId, 'tainted', 'memory', tx));
      const seen = used.get(ctx.runId) ?? new Map<number, number>();
      ids.forEach((id) => seen.set(id, (seen.get(id) ?? 0) + 1));
      used.set(ctx.runId, seen);
    }
    return accepted;
  }
  function pins(agentId: string, ctx?: Read, dropped: Budget = { count: 0, tokens: 0 }) {
    const level = visibility(d, agentId, ctx);
    if (level === 'none') return [];
    const result: MemoryEntry[] = [];
    for (const owner of level === 'all' ? [agentId, null] : [agentId]) {
      const rows = d.db.conn
        .prepare(
          `SELECT * FROM memories WHERE agent_id IS ? AND pinned=1 AND status='active' ORDER BY updated_at DESC,seq DESC`,
        )
        .all(owner) as Row[];
      result.push(
        ...consume(
          level === 'private' ? rows.filter((row) => !row.tainted) : rows,
          ctx,
          owner ? 2000 : 1000,
          dropped,
        ),
      );
    }
    return result;
  }
  async function ranked(input: Retrieval, ctx?: Read) {
    const level = visibility(d, input.agentId, ctx);
    if (level === 'none' || level === 'pinned' || (level === 'private' && input.workspaceOnly))
      return [];
    const request = {
      ...input,
      ...(ctx ? { runId: ctx.runId } : {}),
      ...(level === 'private' ? { excludeTainted: true, includeWorkspace: false } : {}),
    };
    const hits = await d.embeddings.retrieve(request);
    if (level !== visibility(d, input.agentId, ctx)) return [];
    const read = d.db.conn.prepare("SELECT * FROM memories WHERE seq=? AND status='active'");
    const rows: Row[] = [];
    for (const hit of hits) {
      const r = read.get(hit.seq) as Row | undefined;
      if (!r || (input.mode === 'auto' && r.pinned) || (input.kind && r.kind !== input.kind))
        continue;
      if (
        r.agent_id
          ? r.agent_id !== input.agentId || input.workspaceOnly
          : level !== 'all' || !(input.includeWorkspace || input.workspaceOnly)
      )
        continue;
      if (level === 'private' && r.tainted) continue;
      rows.push(r);
    }
    return rows;
  }
  async function recall(
    agentId: string,
    query: string,
    limit: number,
    signal?: AbortSignal,
    ctx?: Read,
    dropped: Budget = { count: 0, tokens: 0 },
  ) {
    if (!query.trim() || limit < 1) return [];
    const rows = await ranked(
      {
        agentId,
        query: truncate(d, query),
        limit: Math.min(limit, 5),
        corpus: 'memory',
        mode: 'auto',
        includeWorkspace: true,
        ...(signal ? { signal } : {}),
      },
      ctx,
    );
    return consume(rows, ctx, 1000, dropped);
  }
  async function search(raw: unknown, ctx: Read) {
    const { query, kind, scope, limit } = Search.parse(raw);
    const { agentId } = runFacts(d, ctx.runId);
    const rows = await ranked(
      {
        agentId,
        query,
        limit,
        mode: 'search',
        corpus: 'memory',
        includeWorkspace: !scope,
        workspaceOnly: scope === 'workspace',
        ...(kind ? { kind } : {}),
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
      ctx,
    );
    const entries = consume(rows, ctx, Infinity, { count: 0, tokens: 0 });
    return {
      items: entries.map(({ id, title, content, kind, scope, updatedAt }) => ({
        memory_id: id,
        title,
        content,
        kind,
        scope,
        updatedAt,
      })),
    };
  }
  return {
    pins,
    recall,
    search,
    tools(runId: string) {
      const { agentId } = runFacts(d, runId);
      const level = visibility(d, agentId, { runId });
      if (!agent(d.db.conn, agentId).memory_enabled) return [];
      return [
        'remember',
        'forget_memory',
        ...(level === 'all' || level === 'private' ? ['memory_search'] : []),
      ];
    },
    async context(ctx: Read & { query: string }) {
      const { agentId } = runFacts(d, ctx.runId);
      const dropped = { count: 0, tokens: 0 };
      const recalled = await recall(agentId, ctx.query, 5, ctx.signal, ctx, dropped);
      return { pins: pins(agentId, ctx, dropped), recall: recalled, dropped };
    },
    finishRun(runId: string) {
      const ids = used.get(runId);
      if (!ids) return;
      d.db.write((tx) =>
        tx.conn
          .prepare(
            'UPDATE memories SET use_count=use_count+delta,last_used_at=? FROM (SELECT CAST(key AS INTEGER) entry_seq,value delta FROM json_each(?)) WHERE seq=entry_seq',
          )
          .run(d.clock.now(), JSON.stringify(Object.fromEntries(ids))),
      );
      used.delete(runId);
    },
  };
}
