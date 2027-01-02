import * as z from 'zod';
import { credentialAskedIn } from '@koda/contracts/security/credential-check';
import { ASK_FIELD_KINDS, type AskField } from '@koda/contracts/lib/form-answer';
import { elicitationQuestion } from '../../mcp';
import { blocked } from './m6-bridge-access';
import type { Kernel } from './types';

type Ask = (params: object) => Promise<string>;
type Option = { label: string; description?: string | undefined };
/** What a form can show: a label, an explanation, its title and its options (L08 §5.10). */
const LABEL = 200;
const HELP = 500;
const OPTIONS = 50;
const text = z.string().min(1).max(65_536);
const answered = z.object({ answered: z.literal(true), values: z.record(z.string(), z.unknown()) });
const questions = z.object({
  questions: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        question: text,
        header: z.string().max(65_536).nullish(),
        options: z
          .array(z.object({ label: text, description: z.string().max(65_536).nullish() }))
          .nullish(),
        isOther: z.boolean().optional(),
        isSecret: z.literal(false).optional(),
      }),
    )
    .min(1)
    .max(12),
});
const copilot = z.object({
  question: text,
  choices: z.array(text).optional(),
  allowFreeform: z.boolean().default(true),
});
const claude = z.object({
  questions: z
    .array(
      z.object({
        question: text,
        header: z.string().max(65_536).optional(),
        options: z
          .array(z.object({ label: text, description: z.string().max(65_536).optional() }))
          .min(1),
        multiSelect: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(12),
});
const AskKind = z.enum(ASK_FIELD_KINDS);
const form = z.object({ message: text, mode: z.literal('form') });

/** A CLI has no limit for its texts. The mark shows the person that there was more (R5856). */
function shown(value: string, max: number) {
  if (value.length <= max) return value;
  return value.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

interface Question {
  id: string;
  /** The id of its field. The form takes fewer characters in an id than the CLIs do. */
  alias: string;
  question: string;
  options: Option[];
  free: boolean;
  /** More than one option may be chosen. */
  many?: boolean | undefined;
}
const choosing = ({ free, options }: Question) => !free && options.length > 0;
/** An option answers with its name, or with its place when the name is too long or not unique. */
const valueOf = (options: Option[], i: number) => {
  const { label = '' } = options[i] ?? {};
  return label.length <= LABEL && options.findIndex((o) => o.label === label) === i
    ? label
    : `#${i + 1}`;
};
/** The question as the CLI wrote it, for the credential check: the form can cut a text. */
function asked(q: Question): AskField {
  return {
    id: q.id,
    label: q.question,
    kind: choosing(q) ? 'select' : 'text',
    options: q.options.map((o) => ({ ...o, value: o.label })),
  };
}
function field(q: Question): AskField {
  const base = { id: q.alias, label: shown(q.question, LABEL), required: true };
  const rest = q.question.length > LABEL ? q.question : '';
  if (choosing(q) && q.options.length <= OPTIONS)
    return {
      ...base,
      kind: q.many ? 'checkbox' : 'select',
      ...(rest ? { help: shown(rest, HELP) } : {}),
      options: q.options.map((o, i) => ({
        value: valueOf(q.options, i),
        label: shown(o.label, LABEL),
        ...(o.description ? { description: shown(o.description, HELP) } : {}),
      })),
    };
  const help = [rest, q.options.map((o) => o.label).join(' / ')].filter(Boolean).join('\n');
  return { ...base, kind: 'text', ...(help ? { help: shown(help, HELP) } : {}) };
}
async function values(ask: Ask, title: string, fields: object[]) {
  const reply = await ask({ title: shown(title, HELP), fields });
  return answered.parse(JSON.parse(reply)).values;
}
async function answers(ask: Ask, title: string, list: Question[], headers = title) {
  if (credentialAskedIn({ title: headers, fields: list.map(asked) }) !== null) throw blocked();
  const fields = list.map(field);
  const result = await values(ask, title, fields);
  return list.map((q, i) => {
    const value = result[q.alias];
    if (fields[i]?.kind === 'text') return z.string().parse(value);
    const chosen = z.array(z.string()).parse(Array.isArray(value) ? value : [value]);
    const labels = q.options.filter((_, n) => chosen.includes(valueOf(q.options, n)));
    if (!labels.length || labels.length !== chosen.length) throw blocked();
    return labels.map((o) => o.label).join(', ');
  });
}
export async function codexInput(input: unknown, ask: Ask) {
  const q = questions.parse(input).questions;
  if (new Set(q.map((x) => x.id)).size !== q.length) throw blocked();
  // The one title of the form would hide the later headers.
  const headers = q.map((x) => x.header ?? '').join(' ');
  const list = q.map((x, i) => ({
    id: x.id,
    alias: 'q' + i,
    question: x.question,
    options: (x.options ?? []).map((o) => ({
      label: o.label,
      ...(o.description ? { description: o.description } : {}),
    })),
    free: !!x.isOther,
  }));
  const title = q[0]?.header || list[0]?.question || '';
  const given = await answers(ask, title, list, headers);
  return { answers: Object.fromEntries(list.map((x, i) => [x.id, { answers: [given[i]] }])) };
}
/** `AskUserQuestion`: the CLI reads the answers from the input that the permission gives back. */
export async function claudeInput(input: unknown, ask: Ask) {
  const q = claude.parse(input).questions;
  const list = q.map((x, i) => ({
    id: x.question,
    alias: 'q' + i,
    question: x.question,
    options: x.options,
    free: false,
    many: x.multiSelect,
  }));
  const title = q[0]?.header || list[0]?.question || '';
  const given = await answers(ask, title, list, q.map((x) => x.header ?? '').join(' '));
  return { answers: Object.fromEntries(list.map((x, i) => [x.question, given[i]])) };
}
export async function copilotInput(input: unknown, ask: Ask) {
  const q = copilot.parse(input);
  const choices = q.choices ?? [];
  if (!q.allowFreeform && !choices.length) throw blocked();
  const options = choices.map((label) => ({ label }));
  const one = { id: 'answer', alias: 'answer', question: q.question, options };
  const [answer = ''] = await answers(ask, q.question, [{ ...one, free: q.allowFreeform }]);
  return { answer, wasFreeform: !choices.includes(answer) };
}
/** A form of an MCP server, which Codex and ACP hand on in the shape of MCP (L15 §4.5). */
export async function formInput(k: Kernel, input: unknown, ask: Ask) {
  try {
    const { message } = form.parse(input);
    const { block, validate } = elicitationQuestion(k.ids.next('eli'), k.clock.now(), input);
    if (block.type !== 'form' || !validate) return { action: 'decline' };
    // The name of a property can have characters that the id of a field cannot.
    const own = block.fields.map(({ kind, ...rest }) => ({ ...rest, kind: AskKind.parse(kind) }));
    const fields = own.map(({ kind, label, required, options }, i) => ({
      ...{ id: 'q' + i, kind, label, required, options },
    }));
    if (credentialAskedIn({ title: message, fields: own }) !== null) throw blocked();
    const result = await values(ask, message, fields);
    const given = own.map(({ id }, i) => [id, result['q' + i]] as const);
    const content = validate(Object.fromEntries(given.filter(([, v]) => v !== undefined)));
    return { action: 'accept', content };
  } catch {
    return { action: 'decline' };
  }
}
