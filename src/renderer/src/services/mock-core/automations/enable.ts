import type { KodaErrorCode } from '@koda/contracts/errors';
import type { PausedReason } from '@koda/contracts/entities/automations';
import type { MockContext } from '../handlers/types';
import type { StoredAutomation } from './state';

/** Turning an automation on again (L18 §4.1). */

/** An agent wrote it and strangers can start it, so a person confirms it first (§5.15). */
export const unconfirmed = (row: StoredAutomation) =>
  row.author === 'agent' && row.trigger.kind !== 'schedule';

/** Every cause that keeps it off, in the order of §4.1. */
function standing(
  ctx: MockContext,
  row: StoredAutomation,
): { reason: PausedReason; code: KodaErrorCode } | null {
  const agent = ctx.state.agents.find((candidate) => candidate.id === row.agentId);
  if (!agent) return { reason: 'agent-missing', code: 'automation.agent_missing' };
  if (agent.state === 'archived') return { reason: 'agent-archived', code: 'agent.archived' };
  const { trigger } = row;
  if (trigger.kind === 'event' && trigger.accountId !== undefined) {
    const account = ctx.state.connections.catalogue
      .get(trigger.integrationId)
      ?.view.accounts.find(({ id }) => id === trigger.accountId);
    if (account?.status !== 'connected')
      return { reason: 'integration', code: 'integrations.account_expired' };
  }
  if (trigger.kind === 'webhook' && row.secret === null && !unconfirmed(row))
    return { reason: 'secret', code: 'secret.not_found' };
  if (unconfirmed(row))
    return { reason: 'needs-confirmation', code: 'automation.needs_confirmation' };
  return null;
}

/** Null when it is on now. A cause that is found is recorded, except the archive of its agent. */
export function enable(ctx: MockContext, row: StoredAutomation): KodaErrorCode | null {
  const cause = standing(ctx, row);
  if (cause) {
    if (cause.reason !== 'agent-archived') ctx.state.automations.pause(row, cause.reason);
    return cause.code;
  }
  if (!row.enabled) ctx.state.automations.edit(row, { enabled: true, pausedReason: undefined });
  return null;
}
