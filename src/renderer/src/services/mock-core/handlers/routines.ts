import type { AutomationDraft, AutomationPatch } from '@koda/contracts/entities/automations';
import * as commands from '../automations/commands';
import { routineView } from '../automations/view';
import type { StoredAutomation } from '../automations/state';
import { fail, optionalKey, result, str } from '../kernel';
import type { MockContext, MockHandlers } from './types';

/** `routines.*` of the mock Core: the automations an agent owns (L18 §3.1, §3.2). */

function find(input: Record<string, unknown>, ctx: MockContext): StoredAutomation {
  const row = ctx.state.automations.get(str(input, 'id'));
  return row.owner === 'agent' ? row : fail('rpc.not_found', row.id);
}

export const routineHandlers: MockHandlers = {
  'routines.list': (input, ctx) =>
    ctx.state.automations.routines(str(input, 'agentId')).map((row) => routineView(ctx, row)),
  'routines.create': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'routines.create', () => {
      const row = commands.create(ctx, 'agent', input as unknown as AutomationDraft);
      return result(routineView(ctx, row), ctx.kernel.head);
    }),
  'routines.update': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'routines.update', () => {
      const row = find(input, ctx);
      commands.update(ctx, row, input.patch as AutomationPatch);
      return result(routineView(ctx, row), ctx.kernel.head);
    }),
  'routines.delete': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'routines.delete', () => {
      commands.remove(ctx, find(input, ctx));
      return result({ ok: true }, ctx.kernel.head);
    }),
};
