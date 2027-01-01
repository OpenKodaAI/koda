import { MemoryTextSchema } from '@koda/contracts/entities/memory';
import { SESSION_EVENT_PAYLOADS } from '@koda/contracts/entities/session-events';
import { isKnownErrorCode } from '@koda/contracts/errors';
import { KodaError } from '../../kernel';
import type { ToolCallOutcome, ToolCallRequest } from '../../tools';
import type { EngineCtx } from '../runs/context';
import { inputDirective } from '../queue/directive';
import { triggerSession } from '../sessions/trigger';
import type { RunFacts } from './model-step';

function queuedDirective(ctx: EngineCtx, { runId, sessionId }: RunFacts) {
  const row = ctx.db.conn
    .prepare(
      `select e.payload,e.session_id,r.input_message_id from runs r join session_events e
         on e.run_id=r.id and e.type='run.queued'
        where r.id=? and r.steps_count=0 and r.trigger in ('user','channel')
          and r.instruction_source='owner' and r.unattended=0 and r.parent_run_id is null
          and e.payload->'$.directive' is not null`,
    )
    .get(runId) as
    { payload: string; session_id: string; input_message_id: string | null } | undefined;
  if (!row) return;
  const { directive, inputMessageId } = SESSION_EVENT_PAYLOADS['run.queued'].parse(
    JSON.parse(row.payload),
  );
  if (!directive || !inputMessageId) return;
  if (
    row.input_message_id !== inputMessageId ||
    triggerSession(ctx.db, sessionId, inputMessageId) !== row.session_id
  )
    throw new KodaError('guardrail.denied');
  const cmd = inputDirective(ctx.db, row.session_id, inputMessageId);
  return { cmd, directive };
}

/** A resumed drive must not repeat a command that opened a tool step before interruption. */
export function firstTool(ctx: EngineCtx, run: RunFacts): ToolCallRequest | undefined {
  const { runId, sessionId, agentId } = run;
  const queued = queuedDirective(ctx, run);
  if (!queued) return;
  const { cmd, directive } = queued;
  const base = { runId, sessionId, agentId, providerCallId: null, stepId: ctx.ids.next('stp') };
  if (directive.kind === 'remember' && cmd?.kind === 'remember') {
    const content = cmd.argument;
    const title = content
      .replace(/\s+/g, ' ')
      .slice(0, MemoryTextSchema.shape.title.maxLength ?? undefined)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd();
    return {
      ...base,
      toolName: 'remember',
      args: { scope: 'agent', kind: 'fact', title, content, pin: false },
    };
  }
  if (directive.kind === 'skill' && cmd?.kind === 'skill') {
    const current = ctx.invocable?.(agentId, cmd.name);
    if (!current || current.id !== directive.id || current.version !== directive.version)
      throw new KodaError('skill.not_available');
    return { ...base, toolName: 'load_skill', args: { name: cmd.name } };
  }
  throw new KodaError('guardrail.denied');
}

export function checkDirective(initial: boolean | undefined, results: readonly ToolCallOutcome[]) {
  if (!initial || results[0]?.status === 'done') return;
  const code = results[0]?.errorCode;
  throw new KodaError(code && isKnownErrorCode(code) ? code : 'guardrail.denied');
}
