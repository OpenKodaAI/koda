import { inherit } from './inherit';
import type { WriteTx } from '../../db';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import { inspection } from './usage';
import { KodaError, isKodaError } from '../../kernel';
import type { CompactionBoundary, CompactionInput, HistoryEntry } from '../ports';
import { runtimeConfirmed } from './confirmation';
import type { CompactionDeps, RuntimeCounts } from './deps';
import { begin, fail, type Job } from './persist';
import { active, hasTools, owner, running, session, windowOf, type Session } from './session';
import { effective, projection } from './project';
import { list, summary, snapshot, empty } from './read';
import { prunable, splitTail, turns } from './layout';
import { execute } from './execute';
import type { Request } from './plan';
export function createCompactions(d: CompactionDeps) {
  const jobs = new Map<string, Job>();
  const tasks = new Set<Promise<void>>();
  const scheduled = new Set<string>();
  const sections = inspection(d);
  d.accounting.onSnapshot?.((id) => sections.updated(id));
  function available(id: string) {
    if (d.killed()) throw new KodaError('guardrail.killed');
    if (jobs.has(id)) throw new KodaError('context.compaction_running');
  }
  function release(j: Job) {
    scheduled.delete(j.id);
    jobs.delete(j.session.id);
    d.engine.ctx.poke();
  }
  function reserve(
    s: Session,
    trigger: Job['trigger'],
    runId?: string,
    focus?: string,
    before?: number,
  ) {
    available(s.id);
    const j: Job = {
      session: s,
      trigger,
      id: d.ids.next('cmp'),
      stop: new AbortController(),
      before: before ?? s.used_tokens ?? 0,
      runId,
      focus,
    };
    // A runtime may not have reported a baseline. Reserve the job in memory until confirmation.
    const changeSeq = d.db.write((tx) =>
      s.runtime !== 'native' && s.used_tokens === null
        ? d.engine.ctx.touch(tx, s.conversation_id)
        : begin(d, tx, j),
    );
    jobs.set(s.id, j);
    return { j, changeSeq };
  }
  function launch(j: Job, r: Request = {}, signal?: AbortSignal) {
    if (scheduled.delete(j.id))
      d.db.write((tx) => d.engine.ctx.touch(tx, j.session.conversation_id));
    const abort = () => j.stop.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const task = execute(d, j, r)
      .catch((error: unknown) => {
        const code = isKodaError(error) ? error.code : 'context.compaction_failed';
        fail(d, j, code);
        if (code === 'context.budget_paused') throw error;
        if (code !== 'context.nothing_to_compact') throw new KodaError(code);
      })
      .finally(() => {
        signal?.removeEventListener('abort', abort);
        tasks.delete(task);
        release(j);
      });
    tasks.add(task);
    return task;
  }
  async function prepare(s: Session, modelId = s.model_id): Promise<CompactionInput> {
    return d.prepare ? d.prepare(s.id, modelId) : { entries: await d.messages.history(s.id) };
  }
  function useful(s: Session, { entries, measure }: CompactionInput, local = false) {
    const current = projection(d, s.id, entries, s.model_id, local);
    return (
      prunable(current.entries).length > 0 ||
      splitTail(turns(current.entries, measure), windowOf(d, s).threshold).range.length > 0
    );
  }
  async function manual(conversationId: string, focus?: string) {
    const id = active(d, conversationId);
    if (d.killed()) throw new KodaError('guardrail.killed');
    if (!id) throw new KodaError('context.nothing_to_compact');
    available(id);
    const runId = owner(d, id),
      s = session(d, id, runId);
    if (s.origin === 'import') throw new KodaError('conversation.read_only');
    // The host folds its own history (L24b §5.24 has no command for it).
    if (s.sync_state !== null) throw new KodaError('host.unsupported_operation');
    if (s.runtime !== 'native' && !d.runtime?.supports(s.runtime, s.id))
      throw new KodaError('context.unsupported_by_runtime');
    if (s.runtime === 'native' && (s.setting === 'off' || !hasRange(s)))
      throw new KodaError('context.nothing_to_compact');
    const input =
      s.runtime === 'native' && !runId && !hasTools(d, id) ? await prepare(s) : undefined;
    if (input && !useful(s, input)) throw new KodaError('context.nothing_to_compact');
    if (active(d, conversationId) !== id || runId !== owner(d, id))
      throw new KodaError('context.cancelled');
    const { j, changeSeq } = reserve(
      s,
      'manual',
      runId,
      focus ? d.redactor.redact(focus).text : undefined,
    );
    const status = runId ? ('scheduled' as const) : ('running' as const);
    if (status === 'scheduled') scheduled.add(j.id);
    else void launch(j, input).catch(() => {});
    return { value: { compactionId: idSchema('cmp').parse(j.id), status }, changeSeq };
  }
  function hasRange(s: Session) {
    const row = effective(d, s.id);
    const boundary = row?.session_id === s.id ? (row.boundary_seq ?? 0) : 0;
    return (
      s.seed === 'inherit' ||
      !!d.db.conn
        .prepare(
          "select 1 from messages where session_id=? and first_seq>? and author_kind='user' and branch='current' and status not in ('deleted','superseded') limit 1 offset 1",
        )
        .get(s.id, boundary)
    );
  }
  function endRun(sessionId: string, runId: string, cancelled = false) {
    const j = jobs.get(sessionId);
    if (!j || j.runId !== runId) return;
    if (cancelled) {
      cancel(j);
      return;
    }
    if (!scheduled.has(j.id)) {
      j.stop.abort();
      return;
    }
    if (hasTools(d, sessionId)) return;
    j.runId = undefined;
    void launch(j).catch(() => {});
  }
  async function beforeCall(b: CompactionBoundary) {
    const id = b.sessionId;
    if (hasTools(d, id)) throw new KodaError('context.cancelled');
    const manual = jobs.get(id);
    if (manual && scheduled.has(manual.id))
      return launch(
        manual,
        {
          ...(b.entries ? { entries: b.entries, measure: b.measure } : {}),
          prefix: b.prefixTokens ?? 0,
        },
        b.signal,
      );
    const s = session(d, id, b.runId);
    if (s.setting === 'off' || s.runtime !== 'native' || !hasRange(s)) return;
    if (
      b.entries &&
      !useful(s, { entries: b.entries, measure: b.measure }, b.trigger === 'overflow')
    )
      return;
    const trigger =
      b.trigger === 'auto' && s.seed === 'inherit' && !effective(d, id) ? 'inherited' : b.trigger;
    const { j } = reserve(s, trigger, b.runId, undefined, b.projected);
    return launch(
      j,
      {
        target: b.targetTokens,
        prefix: b.prefixTokens ?? 0,
        ...(b.entries ? { entries: b.entries, measure: b.measure } : {}),
      },
      b.signal,
    );
  }
  async function prepareSwitch(conversationId: string, nextId: string) {
    const id = active(d, conversationId);
    if (!id) return;
    const s = session(d, id);
    if (s.origin === 'import') throw new KodaError('conversation.read_only');
    if (s.sync_state !== null) return;
    if (jobs.has(id)) throw new KodaError('context.compaction_running');
    if (!s.model_id || nextId === s.model_id || s.runtime !== 'native') return;
    const next = windowOf(d, s, nextId),
      prev = windowOf(d, s);
    const native = !!effective(d, id)?.native_item_blob;
    if (!native && next.limit >= prev.limit) return;
    const input = await prepare(s, nextId);
    const current = projection(d, id, input.entries, nextId, true);
    const estimate = input.measure?.estimate(current.entries, current.preamble).estimateTokens ?? 0;
    if (!native && Math.max(s.used_tokens ?? 0, estimate) < next.threshold) return;
    if (active(d, conversationId) !== id || session(d, id).model_id !== s.model_id)
      throw new KodaError('context.cancelled');
    available(id);
    if (s.setting === 'off' || hasTools(d, id) || running(d, id))
      throw new KodaError('handoff.failed');
    const { j } = reserve(s, 'window_change');
    await launch(j, { ...input, nextId });
  }
  function cancel(j: Job) {
    j.stop.abort();
    if (scheduled.has(j.id)) {
      fail(d, j, 'context.cancelled');
      release(j);
    }
  }
  function kill() {
    for (const j of jobs.values()) cancel(j);
  }
  function start() {
    const rows = d.db.conn
      .prepare("select id,session_id from compactions where status='running'")
      .all() as { id: string; session_id: string }[];
    for (const r of rows)
      fail(
        d,
        {
          id: r.id,
          session: session(d, r.session_id),
          trigger: 'manual',
          before: 0,
          stop: new AbortController(),
        },
        'context.cancelled',
      );
  }
  async function idle() {
    while (tasks.size) await Promise.allSettled([...tasks]);
  }
  const read = (id: string) => {
    const j = jobs.get(id);
    return { ...snapshot(d, id, !!j), compacting: !!j && !scheduled.has(j.id) };
  };
  const service: ContextService<'context'> = {
    compact: ({ conversationId, focus }) => manual(conversationId, focus),
    usage: ({ conversationId }) => {
      const id = active(d, conversationId);
      return id ? read(id) : empty;
    },
    inspect: ({ conversationId }) => sections.read(active(d, conversationId) ?? ''),
    compactions: ({ conversationId, cursor }) => list(d, conversationId, cursor),
    summary: ({ compactionId }) => summary(d, compactionId),
  };
  /** Before its rows go: of the whole conversation, or of one session of it. */
  function purge(tx: WriteTx, conversationId: string, only: string | null = null) {
    sections.purge(tx, conversationId, only);
    const refs = tx.conn
      .prepare(
        "select r.blob_id,r.owner_id from blob_refs r join compactions c on c.id=r.owner_id join sessions s on s.id=c.session_id where r.owner_kind='compaction_summary' and s.conversation_id=? and (? is null or s.id=?)",
      )
      .all(conversationId, only, only) as { blob_id: string; owner_id: string }[];
    for (const row of refs)
      d.blobs.removeRef(tx, row.blob_id, { kind: 'compaction_summary', id: row.owner_id });
  }
  const hooks = {
    forHandoff: (id: string, entries: readonly HistoryEntry[], modelId: string) =>
      projection(d, id, entries, modelId, true),
    runtimeCompleted(id: string, report: RuntimeCounts) {
      const s = session(d, id);
      if (s.runtime === 'native' || active(d, s.conversation_id) !== id || d.killed()) return;
      runtimeConfirmed(
        d,
        {
          id: d.ids.next('cmp'),
          session: s,
          trigger: 'auto',
          before: s.used_tokens ?? 0,
          stop: new AbortController(),
        },
        report,
      );
    },
    purge,
    prepareSwitch,
    switched(tx: WriteTx, id: string) {
      const s = session(d, id);
      if (s.runtime !== 'native' || !d.profiles.profileOf(s.model_id)) return;
      const { limit, buffer } = windowOf(d, s);
      tx.conn
        .prepare(
          'update context_snapshots set model_id=?,limit_tokens=?,buffer_tokens=?,updated_at=? where session_id=?',
        )
        .run(s.model_id, limit, buffer, d.clock.now(), id);
    },
    endRun,
    pause: (id: string) => {
      const j = jobs.get(id);
      if (j && !scheduled.has(j.id)) j.stop.abort();
    },
    busy: (id: string) => jobs.has(id),
    inherit: (tx: WriteTx, from: string, to: string, seq: number) => inherit(d, tx, from, to, seq),
  };
  d.engine.ctx.compactions = hooks;
  return {
    ...hooks,
    service,
    project: (id: string, all: readonly HistoryEntry[], model: string) =>
      projection(d, id, all, model),
    beforeCall,
    start,
    kill,
    idle,
    async close() {
      kill();
      await idle();
    },
    snapshot: read,

    inspect: sections.updated,
    runtimeReport: sections.runtime,
  };
}
