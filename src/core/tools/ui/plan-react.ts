import * as z from 'zod';
import type { Db } from '../../db';
import { KodaError } from '../../kernel';
import type { SessionEventSink } from './deps';
import type { NativeToolSpec } from './spec';

/**
 * `update_plan` (one `plan` block per run, replaced in place on every call) and `react` (an emoji
 * on a message of the run's own conversation, L06 `reaction.set`) of L08 §5.10.
 */

export const UpdatePlanInputSchema = z.strictObject({
  title: z.string().min(1).max(500),
  steps: z
    .array(
      z.strictObject({
        label: z.string().min(1).max(500),
        status: z.enum(['pending', 'active', 'done']),
      }),
    )
    .min(1)
    .max(20),
});

/** One emoji (a pictographic grapheme with its modifiers and joiners), at most 32 code units. */
const EMOJI =
  /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u{200D}|\u{FE0F}|\u{20E3})*$/u;

export const ReactInputSchema = z.strictObject({
  message_id: z.string().regex(/^msg_[0-9A-HJKMNP-TV-Z]{26}$/),
  emoji: z.string().min(1).max(32).regex(EMOJI),
  on: z.boolean(),
});

export type UpdatePlanInput = z.infer<typeof UpdatePlanInputSchema>;
export type ReactInput = z.infer<typeof ReactInputSchema>;

export function updatePlanTool(): NativeToolSpec<UpdatePlanInput, { ok: true }> {
  return {
    name: 'update_plan',
    group: 'ui',
    origin: 'native',
    description:
      'Show or update your plan for this task as a checklist (1 to 20 steps). Each call replaces the previous plan.',
    input: UpdatePlanInputSchema,
    classes: [],
    taints: false,
    timeout: { defaultMs: 30_000, maxMs: 60_000 },
    maxResultTokens: 1_000,
    concurrency: 'serial',
    deferred: false,
    view: { kind: 'block', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
    available: () => true,
    execute(input, ctx) {
      ctx.showBlock({ type: 'plan', title: input.title, steps: input.steps }, { replace: 'plan' });
      return Promise.resolve({ output: { ok: true }, untrusted: null });
    },
  };
}

/** S: the conversation a message belongs to (`undefined` when it does not exist). */
export interface MessageLookup {
  conversationOf(messageId: string): string | undefined;
}

export function reactTool(deps: {
  db: Db;
  events: SessionEventSink;
  messages: MessageLookup;
}): NativeToolSpec<ReactInput, { ok: true }> {
  return {
    name: 'react',
    group: 'ui',
    origin: 'native',
    description:
      'Add (on: true) or remove (on: false) an emoji reaction on a message of this conversation.',
    input: ReactInputSchema,
    classes: ['write'],
    taints: false,
    timeout: { defaultMs: 30_000, maxMs: 60_000 },
    maxResultTokens: 1_000,
    concurrency: 'serial',
    deferred: false,
    view: { kind: 'none', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
    available: () => true,
    execute(input, ctx) {
      // Only messages of its own conversation (L08 §5.10): another one reads as not found.
      if (deps.messages.conversationOf(input.message_id) !== ctx.conversationId) {
        return Promise.reject(new KodaError('message.not_found'));
      }
      deps.db.write((tx) =>
        deps.events.append(tx, {
          sessionId: ctx.sessionId,
          runId: ctx.runId,
          stepId: ctx.stepId,
          type: 'reaction.set',
          payload: {
            messageId: input.message_id,
            emoji: input.emoji,
            actor: ctx.agentId,
            on: input.on,
          },
          principal: `agent:${ctx.agentId}`,
        }),
      );
      return Promise.resolve({ output: { ok: true }, untrusted: null });
    },
  };
}
