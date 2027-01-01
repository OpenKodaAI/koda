import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { KodaError } from '@koda/contracts/errors';
import { credentialAskedIn } from '@koda/contracts/security/credential-check';
import { ASK_FIELD_KINDS, type AskField, type AnswerValue } from '@koda/contracts/lib/form-answer';
import { fail, record, type MockKernel } from '../kernel';

type Row = Record<string, unknown>;
export type Question = Extract<MessageBlockEntity, { type: 'form' | 'decision' }>;
type Decision = Extract<Question, { type: 'decision' }>;

function check(valid: boolean): asserts valid {
  if (!valid) fail('tool.invalid_input');
}

function text(value: unknown, max = 200, min = 1) {
  check(typeof value === 'string' && value.length >= min && value.length <= max);
  return value;
}

function optional(value: unknown, max = 500) {
  return value === undefined ? undefined : text(value, max, 0);
}

function idOf(row: Row) {
  const id = text(row.id, 64);
  check(/^[A-Za-z][A-Za-z0-9_]*$/.test(id));
  return id;
}

function list<T>(value: unknown, min: number, max: number, parse: (entry: Row) => T): T[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max);
  return value.map((item: unknown) => parse(record(item)));
}

function unique(items: { id: string }[]) {
  check(new Set(items.map((item) => item.id)).size === items.length);
}

function choice(row: Row): Decision['options'][number] {
  const tone = row.tone;
  check(
    tone === undefined ||
      tone === 'neutral' ||
      tone === 'success' ||
      tone === 'warning' ||
      tone === 'danger' ||
      tone === 'info',
  );
  check(row.recommended === undefined || typeof row.recommended === 'boolean');
  return {
    id: idOf(row),
    label: text(row.label),
    description: optional(row.description),
    tone,
    recommended: row.recommended,
  };
}

function defaultValue(value: unknown): AnswerValue | undefined {
  if (value === undefined || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  check(Array.isArray(value) && value.every((one: unknown) => typeof one === 'string'));
  return value as string[];
}

function field(row: Row): AskField {
  const kind = ASK_FIELD_KINDS.find((kind) => kind === row.kind);
  check(kind !== undefined);
  check(row.required === undefined || typeof row.required === 'boolean');
  const options =
    row.options === undefined
      ? undefined
      : list(row.options, 1, 50, (option) => ({
          value: text(option.value),
          label: text(option.label),
          description: optional(option.description),
        }));
  check((kind !== 'select' && kind !== 'radio') || options !== undefined);
  return {
    id: idOf(row),
    kind,
    label: text(row.label),
    required: row.required,
    placeholder: optional(row.placeholder),
    help: optional(row.help),
    options,
    defaultValue: defaultValue(row.default_value),
  };
}

function decision(kernel: MockKernel, args: Row): Question {
  const options = list(args.options, 2, 6, choice);
  unique(options);
  const details =
    args.details === undefined
      ? undefined
      : list(args.details, 0, 8, (detail) => ({
          label: text(detail.label),
          value: text(detail.value, 500),
        }));
  return {
    type: 'decision',
    id: kernel.newId('dec'),
    title: text(args.title, 500),
    description: optional(args.description),
    options,
    details,
  };
}

function form(kernel: MockKernel, args: Row): Question {
  const fields = list(args.fields, 1, 12, field);
  unique(fields);
  const title = text(args.title, 500);
  const description = optional(args.description);
  const submitLabel = args.submit_label === undefined ? '' : text(args.submit_label);
  if (credentialAskedIn({ title, description, fields, submit_label: submitLabel }) !== null)
    fail('tool.use_request_secret');
  return { type: 'form', id: kernel.newId('frm'), title, description, fields, submitLabel };
}

/** Test scripts can supply arbitrary arguments. Only tool fields may become a chat card. */
export function question(kernel: MockKernel, name: string, args: Row) {
  try {
    if (name === 'ask_user') return form(kernel, args);
    if (name === 'request_decision') return decision(kernel, args);
  } catch (error) {
    if (error instanceof KodaError) return { errorCode: error.code };
    throw error;
  }
  return undefined;
}
