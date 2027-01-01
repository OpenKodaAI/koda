import { defineTool, type AvailabilityCtx, type ToolCtx } from '../registry/spec';
import type { ContextTools } from './ports';
import { block, currentMessage, read, runOf, searchView, used, write } from './run';

export function memoryTools(deps: ContextTools) {
  const { memory } = deps;
  const available = (name: keyof typeof memory.inputs) => (ctx: AvailabilityCtx) =>
    !!ctx.runId && memory.tools(ctx.runId).includes(name);
  function identity(ctx: ToolCtx, askReasons?: string[]) {
    runOf(deps.db, ctx);
    return {
      runId: ctx.runId,
      messageId: currentMessage(deps, ctx),
      callId: ctx.stepId,
      signal: ctx.signal,
      ...(askReasons ? { askReasons } : {}),
    };
  }
  async function remember(input: unknown, ctx: ToolCtx, reasons?: string[]) {
    const { memory_id, status } = await memory.remember(input, identity(ctx, reasons));
    return { output: { memory_id, status } };
  }
  async function forget(input: unknown, ctx: ToolCtx, reasons?: string[]) {
    const { status } = await memory.forget(input, identity(ctx, reasons));
    return { output: { status } };
  }
  return [
    defineTool({
      ...write,
      name: 'remember',
      group: 'memory',
      persistence: 'memory',
      description:
        'Save a durable fact, preference, project note or feedback. Request a pin only for information needed every turn. A pin and workspace changes require approval.',
      input: memory.inputs.remember,
      available: available('remember'),
      view: block,
      execute: remember,
      propose: remember,
    }),
    defineTool({
      ...write,
      name: 'forget_memory',
      group: 'memory',
      classes: ['delete'],
      persistence: 'memory',
      description: 'Remove a stored memory by its memory_id. A pending approval is not a deletion.',
      input: memory.inputs.forget_memory,
      available: available('forget_memory'),
      view: used,
      execute: forget,
      propose: forget,
    }),
    defineTool({
      ...read,
      name: 'memory_search',
      group: 'memory',
      description:
        'Find active memories relevant to this request. Filter by kind or scope when useful.',
      input: memory.inputs.memory_search,
      available: available('memory_search'),
      view: searchView,
      async execute(input, ctx) {
        runOf(deps.db, ctx);
        const { items } = await memory.search(input, { runId: ctx.runId, signal: ctx.signal });
        return {
          output: {
            items: items.map(({ updatedAt, ...item }) => ({ ...item, updated_at: updatedAt })),
          },
        };
      },
    }),
  ];
}
