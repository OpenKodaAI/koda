import type { WhatsappTemplate } from '@koda/contracts/entities/chat-bridge';
import * as z from 'zod';

/** What an approved template can carry of a reply (R4303). */

const BODY_MAX = 1_024;
const VARIABLE = /\{\{\s*([\w]+)\s*\}\}/g;

const Component = z.looseObject({
  type: z.string(),
  format: z.string().optional(),
  text: z.string().optional(),
  buttons: z.array(z.looseObject({ type: z.string(), url: z.string().optional() })).optional(),
});
const Templates = z.looseObject({
  data: z.array(
    z.looseObject({
      name: z.string(),
      language: z.string(),
      status: z.string(),
      parameter_format: z.string().optional(),
      components: z.array(Component),
    }),
  ),
});

const variablesOf = (text: string | undefined) => [...(text ?? '').matchAll(VARIABLE)];

/** Meta refuses line breaks, tabs and more than four spaces in a row inside a variable. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Null: it is not approved in this language, or it asks for something a reply does not have. */
export function fillTemplate(
  answer: unknown,
  { name, language }: WhatsappTemplate,
  reply: string,
): { template: Record<string, unknown>; whole: boolean } | null {
  const found = Templates.safeParse(answer).data?.data.find(
    (row) => row.name === name && row.language === language && row.status === 'APPROVED',
  );
  if (!found) return null;
  const base = { name, language: { code: language } };
  const body = found.components.find(({ type }) => type === 'BODY')?.text;
  const others = found.components.filter(({ type }) => type !== 'BODY');
  const unfillable = others.some(
    ({ format, text, buttons }) =>
      (format !== undefined && format !== 'TEXT') ||
      variablesOf(text).length > 0 ||
      (buttons ?? []).some(
        (button) =>
          variablesOf(button.url).length > 0 ||
          !/^(QUICK_REPLY|URL|PHONE_NUMBER)$/.test(button.type),
      ),
  );
  const variables = variablesOf(body);
  if (unfillable || body === undefined || variables.length > 1) return null;
  const variable = variables[0];
  if (!variable) return { template: base, whole: false };
  const room = BODY_MAX - (body.length - variable[0].length);
  const text = oneLine(reply);
  if (room < 1 || text === '') return null;
  const whole = text.length <= room;
  const cut = whole ? text : `${text.slice(0, room - 1).replace(/[\ud800-\udbff]$/, '')}…`;
  const named = found.parameter_format === 'NAMED' ? { parameter_name: variable[1] } : {};
  return {
    template: {
      ...base,
      components: [{ type: 'body', parameters: [{ type: 'text', ...named, text: cut }] }],
    },
    whole,
  };
}
