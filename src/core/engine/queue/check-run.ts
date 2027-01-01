import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import type { RunAgent } from '../runs/ports';
import { NON_TERMINAL_SQL } from '../runs/rows';
import type { RunProvenance } from './ports';
import { directive, inputDirective, resolveDirective } from './directive';
import { decide } from '../runs/table';

/**
 * What may refuse a new run (row 1, `enqueue`), decided before anything is written: the kill switch
 * (`guardrail.killed`), a conversation under maintenance, 20 runs already waiting in the session
 * (`queue.full`, §5.3 rule 2), a missing model and the runtime's policy. It also picks the model,
 * provider, effort and permission mode from the conversation, else the agent (L06 §2.3).
 */

export const QUEUE_MAX = 20;

const MODES: readonly PermissionMode[] = ['plan', 'ask', 'auto-edit', 'full-access'];

/** Device principals are capped at `auto-edit` (L09 §5.1). */
export function capForPrincipal(mode: PermissionMode, principal: Principal): PermissionMode {
  if (!principal.startsWith('device:')) return mode;
  return MODES.indexOf(mode) > MODES.indexOf('auto-edit') ? 'auto-edit' : mode;
}

export interface EnqueueInput {
  sessionId: string;
  conversationId: string;
  agent: RunAgent;
  provenance: RunProvenance;
  /** The run starts with a tainted session, before its taint row is written. */
  tainted?: boolean;
  /** `sessionId` is new: its row is written with the run. */
  opensSession?: boolean;
  startKey?: string;
  /** The desktop that asks for the run named it already (L24b §5.15). */
  runId?: Id<'run'>;
  inputMessageId?: string;
  inputOrigin?: 'send' | 'rewind';
  /** The run waits until the members of the channel said who answers (L19 §5.1.1). */
  listening?: boolean;
  /**
   * The session is the mirror of a host (§5.17): no event is written here, and no message to read
   * a command from. The words of a person come with it.
   */
  mirror?: { text?: string };
  delivery?: {
    key: string;
    deny?(): never;
    /** The model that the automation asks for: its thread has no row before the first delivery. */
    model?: { modelId: string; connectionId: string };
    /** Where its thread works, for the same reason. Null: on this computer. */
    hostId: string | null;
  };
}

/** What a user's own message, retry or project request answers for. */
export function attendedRun(
  trigger: RunProvenance['trigger'],
  principal: Principal,
): RunProvenance {
  return {
    trigger,
    purpose: 'chat',
    principal,
    unattended: false,
    instructionSource: 'owner',
    modeCap: null,
    chainDepth: 0,
    depth: 0,
    parentRunId: null,
    rootRunId: null,
    retryOfRunId: null,
    taskId: null,
    automationRunId: null,
    lenderRunId: null,
  };
}

interface ConversationModel {
  model_id: string | null;
  provider_connection_id: string | null;
  effort: string | null;
  permission_mode: string | null;
  external_thread_key: string | null;
}

function commandFor(ctx: EngineCtx, tx: WriteTx, input: EnqueueInput) {
  const { mirror, inputMessageId } = input;
  const command = mirror
    ? directive(mirror.text ?? '', input.provenance.principal)
    : inputMessageId
      ? inputDirective(tx, input.sessionId, inputMessageId)
      : undefined;
  // A retry inherits the plan ceiling but must never repeat a memory write.
  if (!command || command.kind === 'plan' || input.inputOrigin !== 'send')
    return { plan: command?.kind === 'plan', requiresSkill: false, payload: {} };
  const action = resolveDirective(ctx, command, input.agent.id);
  return {
    plan: false,
    requiresSkill: action?.kind === 'skill',
    payload: action && action.kind !== 'plan' ? { directive: action } : {},
  };
}

function runMode(
  plan: boolean,
  input: EnqueueInput,
  conv: ConversationModel | undefined,
): PermissionMode {
  const stored = (conv?.permission_mode ?? input.agent.permissionMode) as PermissionMode;
  const { instructionSource, modeCap, principal } = input.provenance;
  if (instructionSource === 'external') return stored === 'plan' ? 'plan' : 'ask';
  if (plan) return 'plan';
  const mode = capForPrincipal(MODES.includes(stored) ? stored : 'ask', principal);
  return modeCap && MODES.indexOf(modeCap.mode) < MODES.indexOf(mode) ? modeCap.mode : mode;
}

function runSelection(ctx: EngineCtx, tx: WriteTx, input: EnqueueInput) {
  const conv = tx.conn
    .prepare(
      'select model_id, provider_connection_id, effort, permission_mode,external_thread_key from conversations where id = ?',
    )
    .get(input.conversationId) as ConversationModel | undefined;
  // The first delivery of a thread creates its conversation, so there is no row to compare yet.
  if (conv && conv.external_thread_key !== (input.delivery?.key ?? null))
    throw new KodaError('run.external_session_required');
  const chosen = input.delivery?.model;
  const modelId = chosen?.modelId ?? conv?.model_id ?? input.agent.modelId;
  const connectionId =
    chosen?.connectionId ?? conv?.provider_connection_id ?? input.agent.providerConnectionId;
  if (!modelId || !connectionId) {
    throw new KodaError('agent.no_model', { params: { agentId: input.agent.id } });
  }
  const command = input.delivery
    ? { plan: false, requiresSkill: false, payload: {} }
    : commandFor(ctx, tx, input);
  const mode = runMode(command.plan, input, conv);
  return { conv, modelId, connectionId, command, mode };
}

function intake(
  ctx: EngineCtx,
  input: EnqueueInput,
  { conv, modelId, connectionId, command, mode }: ReturnType<typeof runSelection>,
) {
  return (
    ctx.cli?.intake(
      {
        sessionId: input.sessionId,
        conversationId: input.conversationId,
        modelId,
        connectionId,
        agentId: input.agent.id,
        mode,
        unattended: input.provenance.unattended,
        external: input.provenance.instructionSource === 'external',
        device: input.provenance.principal.startsWith('device:'),
        tainted: input.tainted === true,
        ...(input.opensSession ? { opensSession: true } : {}),
        ...(input.opensSession && input.delivery && !conv
          ? { opensThread: { hostId: input.delivery.hostId } }
          : {}),
      },
      input.delivery?.deny,
      command.requiresSkill,
    ) ?? 'native'
  );
}

/** Every refusal of a new run, decided before anything is written. */
export function checkRun(ctx: EngineCtx, tx: WriteTx, input: EnqueueInput) {
  const decision = decide(
    {
      state: 'new',
      holdReason: null,
      resumeTo: null,
      pauseRequested: false,
      runtime: 'native',
      hasUnknownStep: false,
    },
    'enqueue',
    { killEngaged: ctx.killSwitch.isEngaged() },
  );
  if (decision.kind === 'refuse') throw new KodaError(decision.code);
  if (ctx.maintenance.has(input.conversationId)) throw new KodaError('conversation.busy');
  // §5.3 rule 2 (adv-m3 engine #14): every run waiting behind the head counts, whether it is
  // `queued` or was parked in place (`paused` with `resume_to = queued`, `held`, `interrupted`).
  const queued = tx.conn
    .prepare(
      `select count(*) from runs where session_id = ? and status in ${NON_TERMINAL_SQL}
          and queue_ord > (select min(queue_ord) from runs
                            where session_id = ? and status in ${NON_TERMINAL_SQL})`,
    )
    .pluck()
    .get(input.sessionId, input.sessionId) as number;
  if (queued >= QUEUE_MAX) {
    throw new KodaError('queue.full', { params: { max: QUEUE_MAX } });
  }
  const selection = runSelection(ctx, tx, input);
  return { ...selection, runtime: intake(ctx, input, selection) };
}
