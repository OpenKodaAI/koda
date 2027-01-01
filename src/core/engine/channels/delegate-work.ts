import type { ToolResult } from '../../tools';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { WorkRuns } from '../queue/ports';
import type { EngineCtx } from '../runs/context';
import type { RunRow } from '../runs/rows';
import type { InputOf } from './channel-work';
import { isMember } from './member-rows';
import { parseMentions } from './mentions';
import type { ChannelsDeps, WorkerPlace, WorkerRow } from './ports';
import { homeOf } from './route';
import { startWorker, type Alone, type HostCaller } from './start';
import { messageOf } from './tool-context';
import { finalMessage, requestOfRun } from './worker-rows';

/** The checks and the start of a delegated worker (L19 §5.4), in the transaction of its caller. */

export interface DelegateWorkDeps {
  ctx: EngineCtx;
  work: WorkRuns;
  deps: ChannelsDeps;
}

function requireTarget(
  { ctx, deps }: DelegateWorkDeps,
  tx: WriteTx,
  run: RunRow,
  agentId: string,
): void {
  const agent = ctx.agents.get(agentId);
  const refused = new KodaError('worker.target_not_allowed', { params: { agentId } });
  if (!agent || agent.state === 'archived') throw refused;
  if (isMember(tx, homeOf(tx, run.conversation_id), agentId)) return;
  const prompt = deps.automationPrompt?.(run) ?? null;
  const named = prompt === null ? [] : parseMentions(prompt, (h) => ctx.agents.find(h)).agents;
  if (!named.some((a) => a.id === agentId)) throw refused;
}

function requireModel({ deps }: DelegateWorkDeps, run: RunRow, model: string): void {
  if (model !== run.model_id && !deps.isReachable?.(run.model_id, model, run.agent_id))
    throw new KodaError('worker.model_not_allowed', { params: { model } });
}

export function startDelegate(
  d: DelegateWorkDeps,
  tx: WriteTx,
  run: RunRow,
  input: InputOf<'delegate'>,
  by: { stepId: string; alone?: Alone; host?: HostCaller; place?: WorkerPlace | undefined },
): WorkerRow {
  const { ctx, deps } = d;
  const limits = deps.limits();
  if (run.depth + 1 > limits.maxDepth)
    throw new KodaError('worker.depth_limit', { params: { max: limits.maxDepth } });
  const calls = tx.conn
    .prepare(`select count(*) from runs where parent_run_id = ? and start_key like 'delegate:%'`)
    .pluck()
    .get(run.id) as number;
  if (calls >= limits.delegatesPerRun)
    throw new KodaError('worker.delegate_limit', { params: { max: limits.delegatesPerRun } });
  // The desktop decided about one that came with an install, when it made the install.
  if (input.agent_id && !by.place) requireTarget(d, tx, run, input.agent_id);
  // An agent runs on its own model, so `model` means nothing for it.
  if (input.model && !input.agent_id) requireModel(d, run, input.model);
  const messageId = messageOf(tx, run.id);
  return startWorker(ctx, d.work, deps, tx, {
    caller: run,
    origin: 'delegate',
    agentId: input.agent_id ?? null,
    instruction: input.instruction,
    label: input.label,
    ...(input.agent_id ? {} : { model: input.model }),
    requestId: requestOfRun(tx, run)?.id ?? null,
    synthesize: false,
    key: `delegate:${by.stepId}`,
    card: messageId ? { messageId, stepId: by.stepId } : null,
    ...(by.alone ? { alone: by.alone } : {}),
    ...(by.host ? { host: by.host } : {}),
    place: by.place,
  });
}

/** What the caller gets for the end of its worker. `sessionId`: of the caller, which now read it. */
export function resultOf(
  { ctx, deps }: DelegateWorkDeps,
  worker: WorkerRow,
  sessionId: string,
): ToolResult {
  const taint = ctx.taint.state?.(worker.session_id) ?? 'clean';
  if (taint === 'exposed') ctx.db.write((tx) => ctx.taint.seed(worker.session_id, sessionId, tx));
  if (worker.state !== 'finished')
    return {
      isError: true,
      output: { session_id: worker.session_id, state: worker.state, error: worker.summary },
    };
  const result = finalMessage(ctx.db, worker.run_id)?.text ?? '';
  const output = { session_id: worker.session_id, result };
  if (taint === 'tainted') return { output, untrusted: { source: 'delegate', origin: null } };
  return {
    output,
    text: `session_id: ${worker.session_id}\n${deps.wrap(`worker:${worker.worker_id}`, result)}`,
  };
}
