import * as z from 'zod';
import type { Db } from '../../db';
import { KodaError } from '../../kernel';
import type { ToolBlobs } from '../ports';
import { utf8Boundary } from '../truncate/truncate';

/**
 * Stored tool results (L08 §5.4): the whole redacted result in a blob owned by its call, paged
 * back byte-identical by `read_tool_output` and `toolCalls.output`. A page never splits a UTF-8
 * sequence; `nextOffset` is a byte offset.
 */

export interface ResultPage {
  text: string;
  nextOffset: number | null;
  totalBytes: number;
}

export interface StoredResultSource {
  stepId: string;
  sessionId: string;
  toolName: string;
  untrusted: boolean;
  target: string | null;
}

const OriginSchema = z.object({
  stepId: z.string(),
  sessionId: z.string(),
  agentId: z.string(),
  modelId: z.string(),
});
type SearchOrigin = z.infer<typeof OriginSchema>;
type Row = z.infer<typeof RowSchema>;

const RowSchema = z.object({
  status: z.string(),
  step_id: z.string(),
  session_id: z.string(),
  tool_name: z.string(),
  result_blob: z.string().nullable(),
  result_preview: z.string().nullable(),
  untrusted: z.number(),
  target: z.string().nullable(),
});

export interface ResultStore {
  /** Undefined for ordinary results. Null means a broken chain that must stay private. */
  searchOrigin(stepId: string): SearchOrigin | null | undefined;
  store(stepId: string, bytes: Uint8Array): Promise<string>;
  /** `toolCalls.output`: any call's stored result. */
  page(stepId: string, offset: number, limit: number): Promise<ResultPage>;
  /** `read_tool_output`: a `blb_` or step id of a call of the same session. */
  pageRef(
    ref: string,
    sessionId: string,
    offset: number,
    limit: number,
    callerStepId?: string,
  ): Promise<{ page: ResultPage; source: StoredResultSource }>;
}

export function createResultStore(deps: { db: Db; blobs: ToolBlobs }): ResultStore {
  const byStep = deps.db.conn.prepare(
    `select step_id, status, session_id, tool_name, result_blob, result_preview, untrusted, target
     from tool_calls where step_id = ?`,
  );
  const byBlob = deps.db.conn.prepare(
    `select step_id, status, session_id, tool_name, result_blob, result_preview, untrusted, target
     from tool_calls where result_blob = ? and session_id = ? order by rowid limit 1`,
  );

  const usage = deps.db.conn.prepare(`
    select c.step_id as stepId,c.session_id as sessionId,c.agent_id as agentId,u.model_id as modelId
    from tool_calls c join steps t on c.step_id=t.id and c.run_id=t.run_id and c.session_id=t.session_id
      join steps model on model.id=(select s.id from steps s where s.run_id=t.run_id and s.kind='model' and s.ord<t.ord order by s.ord desc limit 1)
      join usage_events u on u.id=model.usage_event_id
    where c.step_id=? and model.status='done' and model.session_id=c.session_id`);

  function resolve(ref: string, sessionId: string) {
    const raw: unknown = ref.startsWith('blb_') ? byBlob.get(ref, sessionId) : byStep.get(ref);
    const row = raw === undefined ? undefined : RowSchema.parse(raw);
    return row?.session_id === sessionId ? row : undefined;
  }

  // A complete page can share its blob with its source. Always resolve the first
  // owner, even for calls with identical timestamps, and reject cycles in old data.
  function origin(row: Row): SearchOrigin | null | undefined {
    const seen = new Set<string>();
    while (row.tool_name === 'read_tool_output' && row.status === 'done') {
      if (!row.target || seen.has(row.step_id)) return null;
      seen.add(row.step_id);
      const parent = resolve(row.target, row.session_id);
      if (!parent) return null;
      row = parent;
    }
    if (row.tool_name !== 'web_search') return undefined;
    if (row.status !== 'done') return null;
    return OriginSchema.safeParse(usage.get(row.step_id)).data ?? null;
  }
  function allowed(source: SearchOrigin | null | undefined, callerStepId?: string) {
    if (source === undefined) return true;
    if (!source || !callerStepId) return false;
    const caller = OriginSchema.safeParse(usage.get(callerStepId)).data;
    return (
      caller?.sessionId === source.sessionId &&
      caller.agentId === source.agentId &&
      caller.modelId === source.modelId
    );
  }

  async function read(row: Row, offset: number, limit: number): Promise<ResultPage> {
    if (row.result_blob === null) {
      const bytes = new TextEncoder().encode(row.result_preview ?? '');
      return slice(bytes, offset, limit);
    }
    const total = deps.blobs.size(row.result_blob) ?? 0;
    if (offset >= total) return { text: '', nextOffset: null, totalBytes: total };
    // Read 3 extra bytes so the boundary check sees the continuation bytes after the cut.
    const chunk = await deps.blobs.read(
      row.result_blob,
      offset,
      Math.min(limit + 3, total - offset),
    );
    const end = offset + limit >= total ? chunk.length : utf8Boundary(chunk, limit);
    const text = new TextDecoder().decode(chunk.subarray(0, end));
    const next = offset + end;
    return { text, nextOffset: next >= total ? null : next, totalBytes: total };
  }

  function slice(bytes: Uint8Array, offset: number, limit: number): ResultPage {
    if (offset >= bytes.length) return { text: '', nextOffset: null, totalBytes: bytes.length };
    const end = offset + utf8Boundary(bytes.subarray(offset), limit);
    return {
      text: new TextDecoder().decode(bytes.subarray(offset, end)),
      nextOffset: end >= bytes.length ? null : end,
      totalBytes: bytes.length,
    };
  }

  return {
    searchOrigin(stepId) {
      const raw: unknown = byStep.get(stepId);
      return raw === undefined ? null : origin(RowSchema.parse(raw));
    },
    async store(stepId, bytes) {
      return (await deps.blobs.put(bytes, { kind: 'tool_result', id: stepId })).id;
    },
    async page(stepId, offset, limit) {
      const raw: unknown = byStep.get(stepId);
      if (raw === undefined) throw new KodaError('tool.call_not_found', { params: { stepId } });
      return read(RowSchema.parse(raw), offset, limit);
    },
    async pageRef(ref, sessionId, offset, limit, callerStepId) {
      const row = resolve(ref, sessionId);
      const source = row ? origin(row) : null;
      if (!row || !allowed(source, callerStepId)) {
        throw new KodaError('tool.call_not_found', { params: { stepId: ref } });
      }
      return {
        page: await read(row, offset, limit),
        source: {
          stepId: source?.stepId ?? row.step_id,
          sessionId: row.session_id,
          toolName: source ? 'web_search' : row.tool_name,
          untrusted: !!source || row.untrusted === 1,
          target: source ? null : row.target,
        },
      };
    },
  };
}
