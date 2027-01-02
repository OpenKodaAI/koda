import { permissionModeRank, PermissionModeSchema } from '@koda/contracts/entities/common';
import { RuntimeAckRowsSchema } from '@koda/contracts/entities/runtime-access';
import { KodaError } from '../../kernel';
import { chosenMode } from '../conversations/chosen-mode';
import type { EngineCtx } from '../runs/context';
import { requireRun, type RunRow } from '../runs/rows';
import type { CliHost } from './host';
import type { CliDeps, CliRequest, CliRoute, CliTarget } from './ports';

export function request(ctx: EngineCtx, deps: CliDeps, row: RunRow, route?: CliRoute): CliRequest {
  const input = deps.context.runs.run(row.id);
  if (!input || input.sessionId !== row.session_id || input.agentId !== row.agent_id)
    throw new KodaError('runtime.blocked_by_policy');
  const chosen = chosenMode(ctx.db.conn, row.conversation_id, row.agent_id);
  const mode = PermissionModeSchema.parse(row.permission_mode);
  const current = PermissionModeSchema.parse(
    chosen?.mode ?? ctx.agents.get(row.agent_id)?.permissionMode ?? 'ask',
  );
  return {
    sessionId: row.session_id,
    conversationId: row.conversation_id,
    agentId: row.agent_id,
    modelId: row.model_id,
    connectionId: row.provider_connection_id,
    ...(route?.credentialId ? { credentialId: route.credentialId } : {}),
    ...(route?.rotationFrom ? { rotationFrom: route.rotationFrom } : {}),
    mode: permissionModeRank(current) < permissionModeRank(mode) ? current : mode,
    unattended: row.unattended === 1,
    device: row.initiating_principal.startsWith('device:'),
    tainted: input.sessionTainted,
    external: row.instruction_source === 'external',
  };
}
function exceedsMode(input: CliRequest, target: CliTarget) {
  const { view, mode } = target;
  return (
    (input.external &&
      (view.external.ackRequired || permissionModeRank(mode) > permissionModeRank('ask'))) ||
    (mode === 'full-access' &&
      (view.fullAccess.ackRequired ||
        input.unattended ||
        input.device ||
        (view.fullAccess.unenforced.length > 0 && !target.ackId)))
  );
}
export function checked(deps: CliDeps, input: CliRequest): CliTarget {
  const target = deps.authorize(input);
  const { view, mode, hostId, runtime } = target;
  if (
    target.runtime !== deps.kind(input) ||
    !target.credentialId ||
    !target.revision ||
    view.agentId !== input.agentId ||
    view.runtime !== runtime ||
    view.target !== (hostId ?? 'local') ||
    view.guarantee === 'none' ||
    permissionModeRank(mode) > permissionModeRank(target.decides ?? mode) ||
    permissionModeRank(target.decides ?? mode) > permissionModeRank(input.mode) ||
    exceedsMode(input, target)
  )
    throw new KodaError('runtime.blocked_by_policy');
  return target;
}
export function letters(target: CliTarget) {
  return JSON.stringify(
    RuntimeAckRowsSchema.parse(
      target.view.fullAccess.unenforced.map(({ guardrail: key, level: letter }) => ({
        key,
        letter,
      })),
    ),
  );
}
export function assertCurrent(
  ctx: EngineCtx,
  deps: CliDeps,
  runId: string,
  input: CliRequest,
  target: CliTarget,
  waiting = false,
) {
  const row = requireRun(ctx.db, runId);
  if (
    ctx.killSwitch.isEngaged() ||
    row.session_id !== input.sessionId ||
    row.agent_id !== input.agentId ||
    row.model_id !== input.modelId ||
    row.provider_connection_id !== input.connectionId ||
    row.runtime !== target.runtime ||
    (row.status !== 'running' &&
      (!waiting || !['waiting_approval', 'waiting_input'].includes(row.status)))
  )
    throw new KodaError('runtime.killed');
  // What the turn read since it began is judged for the next one (L05 AC 26). Until then the peer
  // keeps the powers it was started with, and each of its requests is decided with what was read.
  const now = checked(deps, { ...request(ctx, deps, row, input), tainted: input.tainted });
  if (!(waiting ? serves(target, now) : sameTarget(target, now)))
    throw new KodaError('runtime.ack_stale');
  return now;
}
/** Authorize the destination while the new session and its moved runs are still reversible. */
export function verifyRun({ ctx, deps }: CliHost, runId: string, route?: CliRoute) {
  const row = requireRun(ctx.db, runId);
  if (row.runtime === 'native') return;
  const target = checked(deps, request(ctx, deps, row, route));
  if (
    target.runtime !== row.runtime ||
    (!target.hostId && route?.credentialId && target.credentialId !== route.credentialId)
  )
    throw new KodaError('runtime.ack_stale');
  return target;
}
/**
 * Whether a peer in the middle of its turn goes on. A lower mode needs no other process: what the
 * peer asks comes to Koda, which answers with the mode of now (L05 §4.4).
 */
export function serves(target: CliTarget, now: CliTarget) {
  const { mode, ackId } = now;
  const lower =
    target.mediation !== 'none' && permissionModeRank(mode) < permissionModeRank(target.mode);
  const asNow = { ...target, mode, ackId, ...(now.decides ? { decides: now.decides } : {}) };
  return sameTarget(lower ? asNow : target, now);
}
export function sameTarget(first: CliTarget, second: CliTarget) {
  return (
    first.runtime === second.runtime &&
    first.installation === second.installation &&
    first.revision === second.revision &&
    first.credentialId === second.credentialId &&
    first.hostId === second.hostId &&
    first.mode === second.mode &&
    first.decides === second.decides &&
    first.mediation === second.mediation &&
    first.ackId === second.ackId &&
    letters(first) === letters(second)
  );
}
