import type { ToolCallUpdate } from '@agentclientprotocol/sdk';
import * as z from 'zod';
import { record } from './usage';

/** Calls of one session that are open at the same time. */
const MAX_CALLS = 256;
const text = z.object({ type: z.literal('content'), content: z.object({ text: z.string() }) });
const input = z.tuple([text.transform((block) => block.content.text)]).pipe(
  z.tuple([
    z.string().transform((value, ctx) => {
      try {
        return record.parse(JSON.parse(value));
      } catch {
        ctx.addIssue({ code: 'custom' });
        return z.NEVER;
      }
    }),
  ]),
);

/**
 * What each open call said so far. A request for permission is an update of its call, and an agent
 * may leave out there what it said before, such as the kind and the command (L05 §5.6, R5912).
 */
export function openCalls() {
  const calls = new Map<string, ToolCallUpdate>();
  function whole({ toolCallId, ...update }: ToolCallUpdate): ToolCallUpdate {
    const said = Object.entries(update).filter(
      ([name, value]) => value !== undefined && value !== null && name !== 'sessionUpdate',
    );
    return { ...calls.get(toolCallId), ...Object.fromEntries(said), toolCallId };
  }
  return {
    /** The call that a request is about, with what was said before it. */
    whole,
    follow<T extends ToolCallUpdate>(update: T): T {
      const { toolCallId: id, status } = update;
      if (status === 'completed' || status === 'failed') {
        calls.delete(id);
        return update;
      }
      const call = whole(update);
      // Kimi writes the input of a tool as the text of the call, before it asks.
      call.rawInput ??= input.safeParse(call.content).data?.[0];
      if (calls.size < MAX_CALLS || calls.has(id)) calls.set(id, call);
      return call.rawInput === undefined ? update : { ...update, rawInput: call.rawInput };
    },
  };
}
