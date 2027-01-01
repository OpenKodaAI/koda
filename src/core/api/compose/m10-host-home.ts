import type { RunState } from '@koda/contracts/entities/session';
import { isKnownErrorCode } from '@koda/contracts/errors';
import type { ContextModule } from '../../context';
import type { EngineRuns } from '../../engine';
import type { GuardrailsPolicy } from '../../guardrails';
import {
  createHostHome,
  isRead,
  type Found,
  type HomeCall,
  type HostHome,
  type Provenance,
  type Reply,
  type WorkerEnd,
} from '../../host-side/home';
import { isKodaError, KodaError } from '../../kernel';
import { envelopeId, wrapUntrusted } from '../../tools';
import type { AnyToolSpec, ToolCtx, ToolResult } from '../../tools';
import { late } from './late';
import type { HostReads } from './m10-host-reads';
import { cryptoRandom } from './runner-tools';
import type { Kernel } from './types';

/**
 * The tools of a run on a host that work on what the desktop keeps (L08 §5.10, L24b §5.19). A
 * model sees the same tools as on the desktop. Behind them is the desktop itself, or the backlog
 * for it.
 */

const HOME_GROUPS: ReadonlySet<string> = new Set([
  ...['memory', 'knowledge', 'tasks', 'routines', 'channel', 'delegation'],
]);
const HOME_TOOLS: ReadonlySet<string> = new Set(['create_skill', 'revise_skill']);
export const isHomeTool = ({ name, group }: Pick<AnyToolSpec, 'name' | 'group'>) =>
  HOME_GROUPS.has(group) || HOME_TOOLS.has(name);

/** Longer than one call to the desktop, which ends on its own and then waits in the backlog. */
const CALL_MS = 120_000;
const MINUTE = 60_000;
/** A run that takes no step any more has nobody to tell. */
const OVER: ReadonlySet<RunState> = new Set(['completed', 'failed', 'cancelled']);
const NAME_OF: Readonly<Record<string, string>> = {
  remember: 'memory_id',
  forget_memory: 'memory_id',
  create_skill: 'skill_id',
  revise_skill: 'skill_id',
};

export interface HostHomeParts {
  engine: EngineRuns;
  policy: GuardrailsPolicy;
  sent: ContextModule['sentResults'];
  /** Whether that agent came with the install of this run. */
  installed(runId: string, agentId: string): Promise<boolean>;
  reads: Pick<HostReads, 'search'>;
  wait(): number;
  killed(): boolean;
}

export function hostHome(k: Kernel) {
  const parts = late<HostHomeParts>('home of a host');
  const { conn } = k.db;
  const runRow = conn.prepare(
    `select session_id as sessionId, root_run_id as rootRunId, instruction_source as source,
       unattended, chain_depth as chainDepth, status from runs where id = ?`,
  );
  interface Run {
    sessionId: string;
    rootRunId: string;
    source: Provenance['instructionSource'];
    unattended: number;
    chainDepth: number;
    status: RunState;
  }
  const rowOf = (runId: string) => {
    const run = runRow.get(runId) as Run | undefined;
    if (!run) throw new KodaError('run.not_found', { params: { id: runId } });
    return run;
  };
  const callStatus = conn.prepare('select status from tool_calls where step_id = ?').pluck();
  const words = (tool: string, reply: Reply) => {
    const text = JSON.stringify(reply.status === 'done' ? (reply.output ?? null) : reply);
    if (reply.status !== 'done' || !reply.untrusted) return text;
    return wrapUntrusted(text, { id: envelopeId(cryptoRandom), source: tool, origin: null });
  };

  const raise = (runId: string, level: 'exposed' | 'tainted', source: string) =>
    k.db.write((tx) => parts.get().policy.taint.raise(rowOf(runId).sessionId, level, source, tx));

  const stops = k.db.conn.prepare('select 1 from link_tombstones where run_id in (?, ?)');
  const home: HostHome = createHostHome({
    ...{ db: k.db, clock: k.clock, logger: k.logger.child({ module: 'host-home' }) },
    provenance(runId) {
      const { sessionId, rootRunId, source, unattended, chainDepth } = rowOf(runId);
      const { taint, guardrails } = parts.get().policy;
      return {
        ...{ sessionId, rootRunId, instructionSource: source, chainDepth },
        unattended: unattended === 1,
        mode: guardrails.effectiveMode(runId),
        taint: taint.state(sessionId),
        sources: taint
          .sources(sessionId)
          .slice(-64)
          .map((source) => {
            const at = source.indexOf(':');
            if (at < 1) return { kind: source.slice(0, 200) };
            return { kind: source.slice(0, at).slice(0, 200), ref: source.slice(at + 1, at + 201) };
          }),
      };
    },
    toldToStop: (runId) => stops.get(runId, rowOf(runId).rootRunId) !== undefined,
    killed: () => parts.get().killed(),
    hold(tx, runId) {
      if (rowOf(runId).status !== 'running') return false;
      parts.get().engine.transitions.apply(runId, 'home_deferred', 'system', {}, tx);
      return true;
    },
    poke: () => parts.get().engine.scheduler.poke(),
    deliver(tx, { runId, callId, tool, service }, result) {
      const { engine, sent } = parts.get();
      engine.given.deferredResult(tx, { runId, callId, service, result });
      // A call that still goes on ends with this answer.
      if (OVER.has(rowOf(runId).status) || callStatus.get(callId) === 'running') return;
      const before = sent.get(callId);
      if (before === undefined) return;
      if (result.status === 'done' && result.untrusted)
        parts.get().policy.taint.raise(rowOf(runId).sessionId, 'tainted', tool, tx);
      sent.record(callId, `${before}\n\nResult from the desktop:\n${words(tool, result)}`, tx);
    },
    workerHere: (workerRunId) => {
      const run = runRow.get(workerRunId) as Run | undefined;
      if (!run || !OVER.has(run.status)) return undefined;
      const said = parts.get().engine.given.lastWords(workerRunId);
      const untrusted = parts.get().policy.taint.state(run.sessionId) !== 'clean';
      if (run.status === 'completed')
        return { output: { result: said ?? '' }, untrusted, failed: false };
      return { output: { state: run.status }, untrusted: false, failed: true };
    },
    patienceMs: () => parts.get().wait(),
  });

  const resultOf = (tool: string, { output, untrusted, failed }: WorkerEnd): ToolResult => ({
    output,
    untrusted: untrusted ? { source: tool, origin: null } : null,
    ...(failed ? { isError: true } : {}),
  });

  /** The desktop said how far it taints. A session here is as tainted as one there (L09 §5.15). */
  function foundOf(tool: string, runId: string, { output, untrusted, level }: Found): ToolResult {
    if (!untrusted || !level) return resultOf(tool, { output, untrusted, failed: false });
    raise(runId, level, tool);
    return { output, untrusted: { source: tool, origin: null, ownerRecorded: true } };
  }

  /** A `delegate` that this host decides by itself while nobody can be asked (L24b §5.32). */
  async function decidesHere(callId: string, runId: string, input: unknown): Promise<boolean> {
    const { agent_id: named, on } = input as { agent_id?: string; on?: string };
    if (on === 'desktop' || home.asked(callId) || !home.away()) return false;
    return named === undefined || (await parts.get().installed(runId, named));
  }

  async function write(spec: AnyToolSpec, input: unknown, ctx: ToolCtx): Promise<ToolResult> {
    const { name: tool } = spec;
    const call: HomeCall = {
      runId: ctx.runId,
      callId: ctx.stepId,
      tool,
      input,
      signal: ctx.signal,
    };
    const delegates = tool === 'delegate';
    if (delegates && (await decidesHere(call.callId, call.runId, input)))
      return spec.execute(input, ctx);
    const waits = delegates && (input as { wait?: boolean }).wait === true;
    const written = await home.write(call, waits);
    switch (written.status) {
      case 'held':
        return { output: null, held: true };
      case 'deferred': {
        const name = NAME_OF[tool];
        const none = name ? { [name]: null } : {};
        return { output: { ...none, status: 'deferred', callId: call.callId } };
      }
      case 'deferred_full':
        return { output: { status: 'deferred_full' } };
      case 'pending_approval':
        return { output: written.output ?? { status: 'pending_approval' } };
      case 'failed': {
        const { code, params } = written;
        if (!isKnownErrorCode(code)) throw new KodaError('core.internal', { detail: 'home' });
        throw new KodaError(code, params ? { params } : {});
      }
      case 'worker': {
        const { workerRunId, where } = written;
        if (!delegates) return { output: { status: 'started', worker_run_id: workerRunId } };
        return resultOf(tool, await home.workerEnd(call.callId, workerRunId, where, ctx.signal));
      }
      case 'done':
        return resultOf(tool, { ...written, failed: false });
    }
  }

  return {
    ...{ home, raise },
    connect: (made: HostHomeParts) => parts.set(made),
    /** In the place of a tool whose owner is the desktop. The desktop decides about it. */
    divert(spec: AnyToolSpec): AnyToolSpec {
      if (!isHomeTool(spec)) return spec;
      const { propose: _propose, persistence: _kind, operation: _op, ...rest } = spec;
      const { name: tool } = spec;
      const reads = isRead(tool);
      return {
        ...rest,
        classes: ['read'],
        taints: false,
        ...(reads ? {} : { homeCall: true }),
        ...(tool === 'delegate' ? {} : { timeout: { defaultMs: CALL_MS, maxMs: CALL_MS } }),
        available: () => true,
        async execute(input, ctx) {
          if (!reads) return write(spec, input, ctx);
          const { runId, stepId: callId, signal } = ctx;
          try {
            const found = await home.read({ runId, callId, tool, input, signal });
            return foundOf(tool, runId, found);
          } catch (error) {
            if (!isKodaError(error) || error.code !== 'host.home_unreachable') throw error;
            const here = await parts.get().reads.search(tool, input, ctx);
            if (!here) throw error;
            return here;
          }
        },
      };
    },
    /** What a call that waits asked for, when nobody else knows any more. */
    inputOf: home.inputOf,
  };
}
export const patienceOf = (limits: { unattendedMinutes: number }) =>
  limits.unattendedMinutes * MINUTE;
export type HostHomeArea = ReturnType<typeof hostHome>;
