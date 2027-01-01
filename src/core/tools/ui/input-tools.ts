import { type AnswerValue } from '@koda/contracts/lib/form-answer';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { Db } from '../../db';
import { credentialAskedIn } from '@koda/contracts/security/credential-check';
import { KodaError, toIso } from '../../kernel';
import type { AgentInputsService } from './agent-inputs';
import type { InputOutcome } from './answer-check';
import {
  AskUserInputSchema,
  RequestDecisionInputSchema,
  type AskUserInput,
  type RequestDecisionInput,
} from './input-schemas';
import type { NativeToolSpec, ToolCtx } from './spec';

/**
 * `ask_user` and `request_decision` (L08 §5.10 UI group, §5.9): each opens an agent input, shows
 * its `form` / `decision` block and waits for the first answer, the expiry (L09 §5.8.1) or a
 * supersede. They are inert and have no tool timeout. `request_decision` is the agent asking a
 * question; it never grants a permission.
 */

export interface InputToolDeps {
  db: Db;
  inputs: AgentInputsService;
}

type Unanswered = { answered: false; reason: 'expired' | 'superseded' | 'cancelled' };
type FormResult = { answered: true; values: Record<string, AnswerValue> } | Unanswered;
type DecisionResult = { answered: true; option_id: string } | Unanswered;

const common = {
  group: 'ui',
  origin: 'native',
  classes: [],
  taints: false,
  timeout: null,
  maxResultTokens: 4_000,
  concurrency: 'serial',
  deferred: false,
  view: { kind: 'block', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
  available: () => true,
} as const;

async function ask(
  deps: InputToolDeps,
  ctx: ToolCtx,
  kind: 'ask_user' | 'request_decision',
  block: (id: string, expiresAt: string) => MessageBlockEntity,
): Promise<{
  outcome: InputOutcome;
  update: (b: MessageBlockEntity) => void;
  shown: MessageBlockEntity;
}> {
  const { id, expiresAt } = deps.db.write((tx) =>
    deps.inputs.open(tx, {
      kind,
      runId: ctx.runId,
      stepId: ctx.stepId,
      sessionId: ctx.sessionId,
      unattended: ctx.unattended,
    }),
  );
  const shown = block(id, toIso(expiresAt));
  const handle = ctx.showBlock(shown);
  const outcome = await deps.inputs.wait(id, ctx.signal);
  return { outcome, update: handle.update, shown };
}

export function askUserTool(deps: InputToolDeps): NativeToolSpec<AskUserInput, FormResult> {
  return {
    ...common,
    name: 'ask_user',
    description:
      'Ask the person to fill in a short form (1 to 12 fields) and wait for the answer. Never ask for passwords, tokens or keys here: use request_secret.',
    input: AskUserInputSchema,
    async execute(input, ctx) {
      const credential = credentialAskedIn(input);
      if (credential !== null)
        throw new KodaError('tool.use_request_secret', { detail: credential });
      const { outcome, update, shown } = await ask(deps, ctx, 'ask_user', (id, expiresAt) => ({
        type: 'form',
        id,
        expiresAt,
        title: input.title,
        ...(input.description !== undefined ? { description: input.description } : {}),
        fields: input.fields.map(({ default_value, ...field }) => ({
          ...field,
          ...(default_value !== undefined ? { defaultValue: default_value } : {}),
        })),
        submitLabel: input.submit_label ?? '',
      }));
      if (!outcome.answered) return { output: outcome, untrusted: null };
      if (shown.type === 'form') update({ ...shown, submitted: true });
      if (!('values' in outcome)) throw new KodaError('core.internal', { detail: 'form answer' });
      return { output: { answered: true, values: outcome.values }, untrusted: null };
    },
  };
}

export function requestDecisionTool(
  deps: InputToolDeps,
): NativeToolSpec<RequestDecisionInput, DecisionResult> {
  return {
    ...common,
    name: 'request_decision',
    description:
      'Ask the person to choose one of 2 to 6 options and wait for the choice. This is a question, not a permission request.',
    input: RequestDecisionInputSchema,
    async execute(input, ctx) {
      const { outcome, update, shown } = await ask(
        deps,
        ctx,
        'request_decision',
        (id, expiresAt) => ({
          type: 'decision',
          id,
          expiresAt,
          title: input.title,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.details !== undefined ? { details: input.details } : {}),
          options: input.options,
        }),
      );
      if (!outcome.answered) return { output: outcome, untrusted: null };
      if (!('optionId' in outcome)) throw new KodaError('core.internal', { detail: 'decision' });
      if (shown.type === 'decision') update({ ...shown, resolvedOptionId: outcome.optionId });
      return { output: { answered: true, option_id: outcome.optionId }, untrusted: null };
    },
  };
}
