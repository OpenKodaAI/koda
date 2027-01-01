import type { AskedCall, EngineRuns } from '../../engine';
import { minMode, type DecisionInput } from '../../guardrails';
import { KodaError } from '../../kernel';
import type { SkillsModule } from '../../skills';
import { canonicalJson, toolDigest, workToolInputs } from '../../tools';
import type { HomeRequest, HomeTools, Recorded } from '../../work/hosts';
import type { RoutineWriteName } from '../../work/routines';
import type { buildLibraries } from './libraries';
import type { M3Area } from './m3';
import type { registerRoutineTools } from './m7-routines';
import type { Tasks } from './m7-tasks';
import type { Kernel } from './types';

/**
 * What the owners of tasks, routines, memory, skills and channels do for a run on a host (L24b
 * §5.19). Whatever the host says about the run, the call counts as tainted by that host (R79).
 */

export interface HomeParts {
  runs: EngineRuns;
  tasks: Tasks;
  m3: M3Area;
  memory: ReturnType<typeof buildLibraries>['memory'];
  skills: Pick<SkillsModule, 'inputs' | 'write'>;
  routines: ReturnType<typeof registerRoutineTools>;
}

const ENDED = new Set(['completed', 'failed', 'cancelled']);
const MEMORY = { remember: 'remember', forget_memory: 'forget_memory' } as const;
const SKILL = { create_skill: 'create_skill', revise_skill: 'revise_skill' } as const;
const hostSource = (hostId: string) => `host:${hostId}`;
/** As many as the owners keep, with the host itself always among them. */
const SOURCES = 50;

/** Who began the tree of a run, whatever its host says. */
export function originOf(conn: Kernel['db']['conn']) {
  const find = conn.prepare<[string], { source: string; unattended: number }>(
    'select instruction_source as source, unattended from runs where id = ?',
  );
  return (runId: string) => {
    const row = find.get(runId);
    if (!row) throw new KodaError('run.not_found');
    return { external: row.source === 'external', unattended: row.unattended === 1 };
  };
}

export function homeTools(k: Kernel, parts: HomeParts): HomeTools {
  const { runs, tasks, m3, memory, skills, routines } = parts;
  const { conn } = k.db;
  const { asked } = runs.channels;
  const { policy } = m3.guardrails;
  const run = conn.prepare<
    [string],
    {
      agent_id: string;
      session_id: string;
      root_run_id: string;
      status: string;
      instruction_source: Recorded['instructionSource'];
      unattended: number;
      chain_depth: number;
    }
  >(
    `select agent_id, session_id, root_run_id, status, instruction_source, unattended, chain_depth
       from runs where id = ?`,
  );
  const routineWrites = conn
    .prepare<[string]>(
      `select count(*) from host_home_calls where root_run_id = ? and outcome = 'applied'
        and service in ('routine_create', 'routine_update', 'routine_delete')`,
    )
    .pluck();
  const lastMessage = conn
    .prepare<[string]>(
      `select id from messages where run_id = ? and author_kind = 'agent'
        order by status = 'streaming' desc, ord desc limit 1`,
    )
    .pluck();
  const input = conn.prepare<[string]>('select input_message_id from runs where id = ?').pluck();
  const caller: HomeTools['caller'] = (runId) => {
    const row = run.get(runId);
    return (
      row && {
        agentId: row.agent_id,
        sessionId: row.session_id,
        rootRunId: row.root_run_id,
        ended: ENDED.has(row.status),
      }
    );
  };
  /** How the run is, or was when it asked. The owners take the stricter of this and their own. */
  function provenance({ hostId, runId, recorded }: HomeRequest): Omit<Recorded, 'recordedAt'> {
    const row = run.get(runId);
    if (!row) throw new KodaError('run.not_found');
    const sources = [hostSource(hostId), ...(recorded?.sources ?? [])];
    return {
      taint: 'tainted',
      sources: [...new Set(sources)].slice(0, SOURCES),
      instructionSource: recorded?.instructionSource ?? row.instruction_source,
      unattended: recorded?.unattended ?? row.unattended === 1,
      mode: recorded?.mode ?? policy.guardrails.effectiveMode(runId),
      chainDepth: recorded?.chainDepth ?? row.chain_depth,
      waits: recorded?.waits ?? false,
    };
  }
  const callOf = ({ hostId, runId, callId, recorded, input: args }: HomeRequest): AskedCall => ({
    runId,
    callId,
    host: {
      source: hostSource(hostId),
      stays: (args as { on?: string }).on !== 'desktop',
    },
    ...(recorded
      ? {
          recorded: {
            mode: recorded.mode,
            chainDepth: recorded.chainDepth,
            unattended: recorded.unattended,
            external: recorded.instructionSource === 'external',
          },
        }
      : {}),
  });
  const schemaOf = (tool: HomeRequest['tool']) =>
    tool in MEMORY
      ? memory.inputs[tool as keyof typeof MEMORY]
      : tool in SKILL
        ? skills.inputs[tool as keyof typeof SKILL]
        : workToolInputs[tool as 'delegate'];

  async function skill(request: HomeRequest, askReasons: string[]) {
    const { runId, callId, tool, input: args } = request;
    const row = run.get(runId);
    if (!row) throw new KodaError('run.not_found');
    const { sources, mode, chainDepth, instructionSource } = provenance(request);
    const output = await skills.write({
      ...{ agentId: row.agent_id, rootRunId: row.root_run_id, runId, callId },
      ...{ external: instructionSource === 'external', tainted: true, exposed: false },
      ...{ mode, sources, depth: chainDepth, op: tool as keyof typeof SKILL, input: args },
      ...(askReasons.length > 0 ? { askReasons: askReasons as never } : {}),
    });
    return { output, pending: output.status === 'pending_approval' };
  }

  return {
    caller,
    parse(tool, value) {
      const parsed = schemaOf(tool).safeParse(value);
      if (!parsed.success) throw new KodaError('rpc.invalid_input');
      return parsed.data;
    },
    raise(tx, sessionId, { taint, sources }) {
      if (taint === 'clean') return;
      for (const source of sources.length > 0 ? sources : ['host'])
        policy.taint.raise(sessionId, taint, source, tx);
    },
    decide(tx, request) {
      const { runId, callId, tool, input: args } = request;
      const from = caller(runId);
      if (!from) return { decision: 'deny', reasons: ['not_exposed'] };
      const { mode, unattended, instructionSource } = provenance(request);
      const declared = m3.tools.registry.spec(tool)?.classes;
      const question: DecisionInput = {
        runId,
        stepId: callId,
        agentId: from.agentId,
        sessionId: from.sessionId,
        toolName: tool,
        classes: Array.isArray(declared) ? declared : ['write'],
        argsDigest: toolDigest(canonicalJson(args)),
        args: args as Record<string, unknown>,
        recorded: {
          ...{ mode, unattended, tainted: true },
          external: instructionSource === 'external',
        },
      };
      const verdict = policy.guardrails.decide(question);
      policy.guardrails.recordDecision(tx, question, verdict, null);
      return { decision: verdict.decision, reasons: [...verdict.reasonCodes] };
    },
    tasks(tx, { hostId, runId, tool, input: args, recorded }, created) {
      const facts = tasks.facts(runId);
      if (!facts) throw new KodaError('tool.unavailable');
      const write = tasks.board.asAgent[tool as 'task_comment'];
      const { output, untrusted } = write(tx, args as Parameters<typeof write>[1], {
        ...facts,
        mode: recorded ? minMode(facts.mode, recorded.mode) : facts.mode,
        chainDepth: Math.max(facts.chainDepth, recorded?.chainDepth ?? 0),
        tainted: true,
        taintSources: [...new Set([...(facts.taintSources ?? []), hostSource(hostId)])],
        tasksCreated: Math.max(created, tasks.created(runId)),
      });
      return { output, untrusted: !!untrusted };
    },
    routines(tx, { runId, tool, input: args, recorded }) {
      const facts = tasks.facts(runId);
      if (!facts) throw new KodaError('tool.unavailable');
      const { rootRunId, agentId } = facts;
      const write = routines.asAgent[tool as RoutineWriteName];
      const { output } = write(
        tx,
        args as never,
        {
          ...{ runId, rootRunId, agentId, tainted: true },
          mode: recorded ? minMode(facts.mode, recorded.mode) : facts.mode,
          chainDepth: Math.max(facts.chainDepth, recorded?.chainDepth ?? 0),
        },
        Math.max(routines.writes(rootRunId, ''), routineWrites.get(rootRunId) as number),
      );
      return { output, untrusted: false };
    },
    async alone(request, askReasons) {
      const { runId, callId, tool, input: args } = request;
      if (tool in SKILL) return skill(request, askReasons);
      const messageId = lastMessage.get(runId) ?? input.get(runId);
      if (typeof messageId !== 'string') throw new KodaError('run.invalid_transition');
      const { waits: _waits, ...recorded } = provenance(request);
      const call = {
        ...{ runId, messageId, callId, recorded },
        ...(askReasons.length > 0 ? { askReasons } : {}),
      };
      const { memory_id, status } =
        tool === 'remember' ? await memory.remember(args, call) : await memory.forget(args, call);
      return { output: { memory_id, status }, pending: status === 'pending_approval' };
    },
    delegate: (tx, request, how) =>
      asked.delegate(
        tx,
        callOf(request),
        request.input as Parameters<typeof asked.delegate>[2],
        how,
      ),
    channel(tx, request) {
      const name = request.tool as 'channel_assign';
      const output = asked.channel(
        tx,
        callOf(request),
        name,
        request.input as Parameters<typeof asked.channel<typeof name>>[3],
      );
      const workerRunId =
        request.tool === 'channel_assign' && 'workerId' in output ? String(output.workerId) : null;
      const sessionId = workerRunId === null ? undefined : run.get(workerRunId)?.session_id;
      return {
        output,
        worker: workerRunId !== null && sessionId ? { workerRunId, sessionId } : null,
      };
    },
    workerResult(workerRunId) {
      const result = asked.result(workerRunId);
      return (
        result && {
          output: result.text ?? result.output,
          untrusted: !!result.untrusted,
          failed: result.isError === true,
        }
      );
    },
    rootSpent(rootRunId) {
      const root = run.get(rootRunId);
      return (
        m3.safety.budgets.evaluate({
          // Only what was spent counts, and nothing is estimated.
          externalRuntime: true,
          rootRunId,
          agentId: root?.agent_id ?? '',
          modelId: '',
          inputTokens: 0,
          maxOutputTokens: 0,
        }).kind === 'approval'
      );
    },
  };
}
