import { KodaError } from '../../kernel';
import type { ToolCtx } from './spec';

export function executeOperation(_input: unknown, ctx: ToolCtx) {
  if (!ctx.operation) throw new KodaError('tool.unavailable');
  return ctx.operation();
}
