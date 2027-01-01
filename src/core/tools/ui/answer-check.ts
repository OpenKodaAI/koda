import { checkFormValues, type AnswerValue } from '@koda/contracts/lib/form-answer';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { AskUserInputSchema, RequestDecisionInputSchema } from './input-schemas';

/**
 * Checks a `toolInputs.answer` against the request it answers (L08 §3.2 `tool.input_invalid`):
 * a decision needs one of the offered option ids; a form needs values for its own fields, typed
 * as asked. The request is the tool call's stored arguments (`tool_calls.args_json`), parsed again
 * with the tool's schema because it comes from disk.
 */

export type InputKind = 'ask_user' | 'request_decision';

export interface AnswerInput {
  requestId: string;
  optionId?: string | undefined;
  values?: Record<string, AnswerValue> | undefined;
}

export type StoredAnswer = { optionId: string } | { values: Record<string, AnswerValue> };

export type InputOutcome =
  | ({ answered: true } & StoredAnswer)
  | { answered: false; reason: 'expired' | 'superseded' | 'cancelled' };

const Value = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
const StoredAnswerSchema = z.union([
  z.strictObject({ optionId: z.string().min(1) }),
  z.strictObject({ values: z.record(z.string(), Value) }),
]);

function invalid(detail: string): KodaError {
  return new KodaError('tool.input_invalid', { detail });
}

function parseArgs(argsJson: string | undefined): unknown {
  if (argsJson === undefined) throw new KodaError('tool.input_not_pending');
  try {
    return JSON.parse(argsJson) as unknown;
  } catch {
    throw new KodaError('core.internal', { detail: 'bad tool_calls.args_json' });
  }
}

export function checkAnswer(
  kind: InputKind,
  argsJson: string | undefined,
  input: AnswerInput,
): StoredAnswer {
  const args = parseArgs(argsJson);
  if (kind === 'request_decision') {
    const request = RequestDecisionInputSchema.safeParse(args);
    if (!request.success) throw new KodaError('core.internal', { detail: 'bad decision args' });
    if (input.optionId === undefined || input.values !== undefined) throw invalid('optionId');
    if (!request.data.options.some((o) => o.id === input.optionId)) throw invalid('optionId');
    return { optionId: input.optionId };
  }
  const request = AskUserInputSchema.safeParse(args);
  if (!request.success) throw new KodaError('core.internal', { detail: 'bad form args' });
  if (input.values === undefined || input.optionId !== undefined) throw invalid('values');
  return { values: checkFormValues(request.data.fields, input.values) };
}

/** The outcome of a stored `answer` column (data from disk: parsed, never trusted). */
export function answeredOutcome(answerJson: string): InputOutcome {
  let raw: unknown;
  try {
    raw = JSON.parse(answerJson) as unknown;
  } catch {
    raw = undefined;
  }
  const parsed = StoredAnswerSchema.safeParse(raw);
  if (!parsed.success) throw new KodaError('core.internal', { detail: 'bad agent_inputs.answer' });
  return { answered: true, ...parsed.data };
}
