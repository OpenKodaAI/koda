import type { ServiceBlockEntity, ServiceItemEntity } from '@koda/contracts/entities/service-card';
import {
  SERVICE_ONCE_ACTIONS,
  SERVICE_TEXT_ACTIONS,
  type ServiceAction,
} from '../../service-cards';
import { fail, result } from '../kernel';
import { ok, type Handlers } from './shared';

/** The item as its service says it after the action. */
function acted(item: ServiceItemEntity, action: ServiceAction, at: string): ServiceItemEntity {
  const { unread: _, ...rest } = item;
  const actions = (item.actions ?? []).filter(
    (one) => one !== action || !SERVICE_ONCE_ACTIONS.includes(one),
  );
  return {
    ...(action === 'reply' || action === 'archive' ? rest : item),
    actions: ['delete', 'cancel', 'send'].includes(action) ? [] : actions,
    done: { action, at },
  };
}

/**
 * What a click on the card of a service does (L08 §9.4). The mock reaches no service: it checks what
 * the Core checks, and writes the answer into the stored card.
 */
export const serviceCardHandlers = {
  'integrations.act': ({ messageId, block: index, ref, action, text }, ctx) => {
    const { sessions, runs } = ctx.sim;
    const { log, stored } = sessions.find(messageId);
    const block = stored.message.blocks[index];
    if (block?.type !== 'service') fail('db.conflict', messageId);
    const place = block.items.findIndex((item) => item.ref === ref);
    const item = block.items[place];
    // The card changed since the person saw it: the item or what it offers is gone.
    if (!item?.actions?.includes(action)) fail('db.conflict', ref);
    if (SERVICE_TEXT_ACTIONS.includes(action) && !text) fail('rpc.invalid_input', action);
    if (runs.killSwitch) fail('guardrail.killed');
    const { view } = ctx.state.connections.entry(block.integrationId);
    if (view.accounts.length === 0) fail('integrations.not_connected', view.id);
    const items = [...block.items];
    items[place] = acted(item, action, ctx.kernel.iso());
    const next: ServiceBlockEntity = { ...block, items };
    sessions.updateBlock(log, stored, index, next, 'integrations.act');
    return result(ok, ctx.kernel.head);
  },
} satisfies Handlers;
