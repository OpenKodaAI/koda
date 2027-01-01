import { createHash } from 'node:crypto';
import * as z from 'zod';
import { TASK_LIMITS } from '@koda/contracts/entities/tasks';
import type { TaskSyncField } from '@koda/contracts/entities/task-sync';
import { canonicalMarkdown } from './adf-read';
import type { IssueField, LinkedSource, UpstreamIssue } from './ports';

/**
 * The values of an issue in the form both sides are compared in (L17 §5.10.4). A task keeps the
 * hash of what the tracker last said, `external_hashes[field]`. A change made here has its row in the
 * outbox, with the same hash as its base.
 */

export const FIELDS = [
  'state',
  'title',
  'description',
  'priority',
  'due',
  'labels',
  'assignee',
] as const satisfies readonly IssueField[];

export const hashOf = (value: string): string => createHash('sha256').update(value).digest('hex');

export const titleOf = (text: string): string =>
  [...text.replace(/\s+/g, ' ').trim()].slice(0, TASK_LIMITS.titleMax).join('').trim();
/** Whether the board cannot hold the whole text. Koda must then never send its own part back. */
export const isClipped = (text: string): boolean => text.length > TASK_LIMITS.descriptionMax;
export const descriptionOf = (text: string): string =>
  text
    .replace(/\r\n?/g, '\n')
    .slice(0, TASK_LIMITS.descriptionMax)
    .replace(/[\uD800-\uDBFF]$/, '');

const descriptionForm = (source: LinkedSource, text: string) =>
  source === 'jira' ? canonicalMarkdown(text) : text.replace(/\r\n?/g, '\n').trim();

/** The labels in the form of the board, sorted. */
export type LabelForm = (names: readonly string[]) => string[];
export const labelsForm = (names: readonly string[]): string =>
  [...new Set(names)].sort().join(',');

/** `value` is as the board or the outbox has it: a text, an upstream state id, a day, labels. */
export const formOf = (source: LinkedSource, field: IssueField, value: string): string =>
  field === 'description'
    ? descriptionForm(source, value)
    : field === 'labels'
      ? labelsForm(value.split(',').filter(Boolean))
      : value;

export const fieldHash = (source: LinkedSource, field: IssueField, value: string): string =>
  hashOf(formOf(source, field, value));

export type Values = Readonly<Record<IssueField, string>>;

/** The issue's own values, whole: a text the board cuts still has the hash of the whole text. */
export function valuesOf(issue: UpstreamIssue, labels: LabelForm): Values {
  return {
    title: titleOf(issue.title) || issue.key,
    description: issue.description,
    state: issue.state.id,
    priority: issue.priority,
    due: issue.due ?? '',
    labels: labelsForm(labels(issue.labels)),
    assignee: issue.assignee?.id ?? '',
  };
}

export type Hashes = Partial<Record<IssueField, string>>;

export function hashesOf(source: LinkedSource, values: Values): Record<IssueField, string> {
  return Object.fromEntries(
    FIELDS.map((field) => [field, fieldHash(source, field, values[field])]),
  ) as Record<IssueField, string>;
}

const PerField = <T extends z.ZodType>(value: T) => z.partialRecord(z.enum(FIELDS), value);

/** `tasks.external_hashes`: the agreed hash of each field, and what else the sync must remember. */
const AgreedSchema = z.object({
  ...Object.fromEntries(FIELDS.map((field) => [field, z.string().optional()])),
  /** The state of the board that the state there stands for. */
  placed: z.string().optional(),
  /** The labels there, in the form of the board. */
  names: z.array(z.string()).optional(),
  /** Those of them that the task shows as labels of the tracker. */
  kept: z.array(z.string()).optional(),
  /** Fields that changed here while the outbox was full, and when. */
  unsent: z.partialRecord(z.enum([...FIELDS, 'comment']), z.number()).optional(),
  /** The team or project the issue was last seen in. */
  scope: z.string().optional(),
  /** The description is longer than the board can hold. */
  clipped: z.boolean().optional(),
});
export type Agreed = Hashes & {
  placed?: string | undefined;
  names?: string[] | undefined;
  kept?: string[] | undefined;
  unsent?: Partial<Record<TaskSyncField, number>> | undefined;
  scope?: string | undefined;
  clipped?: boolean | undefined;
};

const read = <T>(schema: z.ZodType<T>, json: string | null, otherwise: T): T => {
  if (json === null) return otherwise;
  const parsed = schema.safeParse(JSON.parse(json));
  return parsed.success ? parsed.data : otherwise;
};
export const agreedOf = (json: string | null): Agreed => read<Agreed>(AgreedSchema, json, {});

export type Times = Partial<Record<IssueField, number>>;
export const timesOf = (json: string | null): Times => read<Times>(PerField(z.number()), json, {});
