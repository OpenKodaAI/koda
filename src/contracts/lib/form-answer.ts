import type { MessageBlockEntity } from '../entities/message-blocks';
import { KodaError } from '../errors';

/** Only request_secret can collect a secret. */
export const ASK_FIELD_KINDS = [
  'text',
  'textarea',
  'select',
  'radio',
  'checkbox',
  'number',
  'date',
  'toggle',
] as const;

type FormField = Extract<MessageBlockEntity, { type: 'form' }>['fields'][number];
export type AskField = Omit<FormField, 'kind'> & { kind: (typeof ASK_FIELD_KINDS)[number] };

export type AnswerValue = string | number | boolean | string[];

function invalid(detail: string): KodaError {
  return new KodaError('tool.input_invalid', { detail });
}

function checkValue(field: AskField, value: AnswerValue): void {
  const allowed = new Set((field.options ?? []).map((o) => o.value));
  switch (field.kind) {
    case 'text':
    case 'textarea':
      if (typeof value !== 'string') throw invalid(`values.${field.id}: text`);
      return;
    case 'date':
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value))
        throw invalid(`values.${field.id}: date`);
      return;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value))
        throw invalid(`values.${field.id}: number`);
      return;
    case 'toggle':
      if (typeof value !== 'boolean') throw invalid(`values.${field.id}: boolean`);
      return;
    case 'select':
    case 'radio':
      if (typeof value !== 'string' || !allowed.has(value))
        throw invalid(`values.${field.id}: option`);
      return;
    case 'checkbox':
      if (field.options === undefined) {
        if (typeof value !== 'boolean') throw invalid(`values.${field.id}: boolean`);
        return;
      }
      if (!Array.isArray(value) || value.some((v) => !allowed.has(v)))
        throw invalid(`values.${field.id}: options`);
      return;
  }
}

/** The values of a form answer, checked against the fields the agent asked for. */
export function checkFormValues(
  fields: readonly AskField[],
  values: Readonly<Record<string, AnswerValue>>,
): Record<string, AnswerValue> {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const out: Record<string, AnswerValue> = {};
  for (const [id, value] of Object.entries(values)) {
    const field = byId.get(id);
    if (!field) throw invalid(`values.${id}: unknown field`);
    checkValue(field, value);
    out[id] = value;
  }
  for (const field of fields) {
    const value = Object.hasOwn(out, field.id) ? out[field.id] : undefined;
    const empty = value === undefined || value === '' || (Array.isArray(value) && !value.length);
    if (field.required === true && empty) throw invalid(`values.${field.id}: required`);
  }
  return out;
}
