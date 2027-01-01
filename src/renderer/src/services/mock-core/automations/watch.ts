import type { MockContext } from '../handlers/types';
import { enable } from './enable';
import { syncRuns } from './runs';

/**
 * What automations do about changes elsewhere (L18 §3.4, §4.1): an agent that is archived or gone,
 * an account that stops working, and the end of a run they started.
 */

function agents(ctx: MockContext): void {
  const { automations } = ctx.state;
  for (const row of [...automations.rows.values()]) {
    const agent = ctx.state.agents.find((candidate) => candidate.id === row.agentId);
    if (!agent) {
      if (row.owner === 'agent') automations.remove(row.id);
      else if (row.agentId !== null) {
        automations.edit(row, { agentId: null });
        if (row.enabled) automations.pause(row, 'agent-missing');
      }
    } else if (agent.state === 'archived') {
      if (row.enabled) automations.pause(row, 'agent-archived');
    } else if (row.pausedReason === 'agent-archived') enable(ctx, row);
  }
}

function accounts(ctx: MockContext): void {
  for (const row of ctx.state.automations.rows.values()) {
    const { trigger } = row;
    if (trigger.kind !== 'event') continue;
    const known = ctx.state.connections.catalogue.get(trigger.integrationId)?.view.accounts;
    const account = known?.find(({ id }) => id === trigger.accountId);
    if (row.enabled && trigger.accountId !== undefined && account?.status !== 'connected')
      ctx.state.automations.pause(row, 'integration');
    // The path of its events may be another one now, and that is told here (R4290).
    else ctx.kernel.change('automations', row.id);
  }
}

export function watchAutomations(ctx: Omit<MockContext, 'clientId'>): () => void {
  const context: MockContext = { ...ctx, clientId: 'core' };
  let seen = ctx.kernel.head;
  return ctx.kernel.onChange(() => {
    const changes = ctx.kernel.changesAfter(seen);
    seen = ctx.kernel.head;
    const topics = new Set(changes.map((change) => change.topic));
    if (topics.has('agents')) agents(context);
    if (topics.has('integrations')) accounts(context);
    for (const { topic, entityId } of changes)
      if (topic === 'conversations' && entityId) syncRuns(context, entityId);
  });
}
