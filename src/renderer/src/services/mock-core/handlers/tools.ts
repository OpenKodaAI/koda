import { checkFormValues, type AskField, type AnswerValue } from '@koda/contracts/lib/form-answer';
import { fail, optionalKey, result, str } from '../kernel';
import type { Question } from '../simulator/questions';
import type { MockContext, MockHandlers } from './types';

function answered(block: Question, input: Record<string, unknown>): Question {
  if (block.type === 'decision') {
    if (block.resolvedOptionId) fail('tool.input_already_answered', block.id);
    const optionId = input.optionId;
    if (
      typeof optionId !== 'string' ||
      input.values !== undefined ||
      !block.options.some((option) => option.id === optionId)
    )
      fail('tool.input_invalid', block.id);
    return { ...block, resolvedOptionId: optionId };
  }
  if (block.submitted) fail('tool.input_already_answered', block.id);
  const values = input.values;
  if (
    typeof values !== 'object' ||
    values === null ||
    Array.isArray(values) ||
    input.optionId !== undefined
  )
    fail('tool.input_invalid', block.id);
  const fields = block.fields.filter((field): field is AskField => field.kind !== 'secret');
  if (fields.length !== block.fields.length) fail('tool.input_invalid', block.id);
  checkFormValues(fields, values as Record<string, AnswerValue>);
  return { ...block, submitted: true };
}

/** Only scripted requests have a waiting run. Fixture transcripts have answerable cards too. */
function answer(input: Record<string, unknown>, ctx: MockContext) {
  const requestId = str(input, 'requestId');
  if (requestId.startsWith('eli_')) fail('tool.input_not_pending', requestId);
  const found = ctx.sim.sessions.findBlock(requestId);
  if (!found) fail('tool.input_not_pending', requestId);
  const { log, stored, index, block } = found;
  if (block.type !== 'decision' && block.type !== 'form') fail('tool.input_not_pending', requestId);
  const resolved = answered(block, input);
  if (stored.runId) {
    const player = ctx.sim.runs.player(stored.runId);
    if (!player) fail('tool.input_not_pending', requestId);
    player.inputAnswered(index, resolved);
  }
  ctx.sim.sessions.updateBlock(log, stored, index, resolved, 'user');
  return result({ ok: true as const }, ctx.kernel.head);
}

export const toolHandlers: MockHandlers = {
  'toolInputs.answer': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'toolInputs.answer', () => answer(input, ctx)),
};
