import type { AvailabilityCtx, ToolCtx, WorkTool } from '../../tools';
import { callerOf, assignedWorker, leadCall } from './tool-context';
import { readRun } from '../runs/rows';
import {
  type ChannelToolName,
  type ChannelWork,
  type ChannelWorkDeps,
  type InputOf,
} from './channel-work';

/** `channel_*` (L19 §3.3, §5.2). Each effect commits as one transaction with its card. */

type ChannelTools = { [N in ChannelToolName]: WorkTool<N> };

export function createChannelTools(
  { ctx }: Pick<ChannelWorkDeps, 'ctx'>,
  work: ChannelWork,
): ChannelTools {
  const isLead = (c: AvailabilityCtx) => !!c.runId && leadCall(ctx.db, c.runId) !== undefined;
  /** Words from outside give nobody work: the worker would take them for an agent's (L09 §5.6.1). */
  const mayGive = (c: AvailabilityCtx) =>
    isLead(c) && !!c.runId && readRun(ctx.db, c.runId)?.instruction_source !== 'external';
  const isWorker = (c: AvailabilityCtx) =>
    !!c.runId && assignedWorker(ctx.db, c.runId) !== undefined;

  /** One transaction. A refusal rejects, as every executor does. */
  const tool = <N extends ChannelToolName>(
    name: N,
    available: (c: AvailabilityCtx) => boolean,
  ): WorkTool<N> => ({
    available,
    execute: (input: InputOf<N>, call: ToolCtx) =>
      new Promise((resolve) =>
        resolve({
          output: ctx.db.write((tx) => work[name](tx, callerOf(tx, call), input, call)),
        }),
      ),
  });

  return {
    channel_assign: tool('channel_assign', mayGive),
    channel_transfer: tool('channel_transfer', mayGive),
    channel_reply: tool('channel_reply', (c) => isLead(c) || isWorker(c)),
    channel_result: tool('channel_result', isWorker),
    channel_cancel: tool('channel_cancel', isLead),
  };
}
