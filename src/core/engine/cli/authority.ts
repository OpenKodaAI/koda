import { permissionModeRank, PermissionModeSchema } from '@koda/contracts/entities/common';
import { RuntimeAckRowsSchema } from '@koda/contracts/entities/runtime-access';
import { KodaError } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import { requireRun, type RunRow } from '../runs/rows';
import type { CliHost } from './host';
import type { CliDeps, CliRequest, CliRoute, CliTarget } from './ports';

export function request(ctx: EngineCtx, deps: CliDeps, row: RunRow, route?: CliRoute): CliRequest {
  const input = deps.context.runs.run(row.id);
  if (!input || input.sessionId !== row.session_id || input.agentId !== row.agent_id)
    throw new KodaError('runtime.blocked_by_policy');
  const override = ctx.db.conn
    .prepare('select permission_mode from conversations where id=?')
    .pluck()
    .get(row.conversation_id);
  const mode = PermissionModeSchema.parse(row.permission_mode);
  const current = PermissionModeSchema.parse(
    override ?? ctx.agents.get(row.agent_id)?.permissionMode ?? 'ask',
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
        input.tainted ||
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
    permissionModeRank(mode) > permissionModeRank(input.mode) ||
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
  const now = checked(deps, request(ctx, deps, row, input));
  if (!sameTarget(target, now)) throw new KodaError('runtime.ack_stale');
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
export function sameTarget(first: CliTarget, second: CliTarget) {
  return (
    first.runtime === second.runtime &&
    first.installation === second.installation &&
    first.revision === second.revision &&
    first.credentialId === second.credentialId &&
    first.hostId === second.hostId &&
    first.mode === second.mode &&
    first.mediation === second.mediation &&
    first.ackId === second.ackId &&
    letters(first) === letters(second)
  );
}
