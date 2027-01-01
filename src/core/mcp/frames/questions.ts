import * as z from 'zod';
import {
  MessageBlockSchema,
  type MessageBlockEntity,
} from '@koda/contracts/entities/message-blocks';
import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';
import { KodaError, toIso } from '../../kernel';

const label = z.string().min(1).max(200);
const choices = z.array(label).min(1).max(50);
const titled = z
  .array(z.object({ const: label, title: label }))
  .min(1)
  .max(50);
const spec = z.object({
  type: z.enum(['string', 'boolean', 'integer', 'number', 'array']),
  title: label.optional(),
  description: z.string().max(500).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  minLength: z.int().nonnegative().optional(),
  maxLength: z.int().nonnegative().optional(),
  format: z.string().optional(),
  enum: choices.optional(),
  enumNames: choices.optional(),
  oneOf: titled.optional(),
  items: z.object({ enum: choices.optional(), anyOf: titled.optional() }).optional(),
  minItems: z.int().nonnegative().optional(),
  maxItems: z.int().nonnegative().optional(),
});
const schema = z.object({
  type: z.literal('object'),
  properties: z.record(z.string().min(1).max(128), spec),
  required: z.array(z.string()).max(20).optional(),
});
type Spec = z.infer<typeof spec>;
type Field = Extract<MessageBlockEntity, { type: 'form' }>['fields'][number];
type Answer = string | number | boolean | string[];
const sensitive =
  /\b(password|passcode|passphrase|secret|token|api[_-]?key|otp|pin|credential|private[_-]?key)\b/i;
function invalid(): never {
  throw new KodaError('rpc.invalid_input');
}
function options(field: Spec) {
  const list = field.type === 'array' ? field.items?.enum : field.enum;
  const named = field.type === 'array' ? field.items?.anyOf : field.oneOf;
  return (
    named?.map((item) => ({ value: item.const, label: item.title })) ??
    list?.map((value, i) => ({ value, label: field.enumNames?.[i] ?? value }))
  );
}
function kind(field: Spec, count?: number): Field['kind'] {
  switch (field.type) {
    case 'boolean':
      return 'toggle';
    case 'number':
    case 'integer':
      return 'number';
    case 'array':
      return count ? 'checkbox' : invalid();
    case 'string':
      if (count) return count <= 4 ? 'radio' : 'select';
      if (field.format === 'date' || field.format === 'date-time') return 'date';
      return (field.maxLength ?? 0) > 200 ? 'textarea' : 'text';
  }
}
function validator(field: Spec): z.ZodType<Answer> {
  const allowed = options(field)?.map((item) => item.value);
  if (field.type === 'boolean') return z.boolean();
  if (field.type === 'number' || field.type === 'integer') {
    const number = field.type === 'integer' ? z.int() : z.number();
    return number.min(field.minimum ?? -Number.MAX_VALUE).max(field.maximum ?? Number.MAX_VALUE);
  }
  const string = z
    .string()
    .min(field.minLength ?? 0)
    .max(Math.min(field.maxLength ?? 65536, 65536))
    .refine((value) => !allowed || allowed.includes(value));
  if (field.type === 'array')
    return z
      .array(string)
      .min(field.minItems ?? 0)
      .max(Math.min(field.maxItems ?? 50, 50))
      .refine((values) => new Set(values).size === values.length);
  if (field.format === 'date') return string.pipe(z.iso.date());
  if (field.format === 'date-time') return string.pipe(z.iso.datetime({ offset: true }));
  if (field.format === 'email') return string.pipe(z.email());
  if (field.format === 'uri') return string.pipe(z.url());
  return string;
}
function refuseSensitive(name: string, field: Spec) {
  if (
    sensitive.test(name) ||
    sensitive.test(field.title ?? '') ||
    field.format?.toLowerCase() === 'password'
  )
    throw new KodaError('mcp.elicitation_sensitive');
}
export function question(id: string, deadline: number, request: unknown) {
  const common = { id, expiresAt: toIso(deadline), title: 'mcp.elicitation.title' };
  const link = z.object({ mode: z.literal('url'), url: z.string() }).safeParse(request);
  if (link.success) {
    const url = link.data.url;
    if (!isOpenableExternalUrl(url, 'server')) throw new KodaError('net.blocked_scheme');
    return {
      url,
      block: MessageBlockSchema.parse({
        ...common,
        type: 'decision',
        description: new URL(url).origin,
        options: [
          { id: 'accept', label: 'mcp.elicitation.open' },
          { id: 'decline', label: 'mcp.elicitation.decline' },
        ],
      }),
    };
  }
  const form = z
    .object({ mode: z.literal('form').optional(), requestedSchema: schema })
    .safeParse(request);
  if (!form.success) invalid();
  const { properties, required = [] } = form.data.requestedSchema;
  if (
    Object.keys(properties).length > 20 ||
    required.some((name) => !Object.hasOwn(properties, name))
  )
    invalid();
  const fields: Field[] = [];
  const shape: Record<string, z.ZodType<Answer | undefined>> = Object.create(null);
  for (const [name, field] of Object.entries(properties)) {
    refuseSensitive(name, field);
    if (Object.hasOwn(Object.prototype, name) || name === 'prototype') invalid();
    const list = options(field);
    const needed = required.includes(name);
    fields.push({
      id: name,
      label: field.title ?? name,
      kind: kind(field, list?.length),
      required: needed,
      ...(field.format === 'date-time' ? { dateTime: true } : {}),
      ...(list ? { options: list } : {}),
    });
    const check = validator(field);
    shape[name] = needed ? check : check.optional();
  }
  return {
    block: MessageBlockSchema.parse({
      ...common,
      type: 'form',
      fields,
      submitLabel: 'mcp.elicitation.submit',
    }),
    validate(values: unknown) {
      const parsed = z.strictObject(shape).safeParse(values ?? {});
      if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > 262144) invalid();
      const result: Record<string, Answer> = {};
      for (const [name, value] of Object.entries(parsed.data))
        if (value !== undefined) result[name] = value;
      return result;
    },
  };
}
