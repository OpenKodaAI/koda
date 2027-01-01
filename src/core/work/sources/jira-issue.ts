import * as z from 'zod';
import { adfToMarkdown } from './adf-read';
import { jiraPriority } from './mapping';
import { newest, Time } from './parse';
import type { IssueField, UpstreamComment, UpstreamIssue } from './ports';

/** Jira Cloud's issue as the sync reads it (REST v3). */

export const MARKER = 'koda.outbox';
export const ISSUE_FIELDS =
  'summary,description,status,resolution,priority,labels,duedate,assignee,created,updated,project';

const Id = z.string().min(1).max(256);
export const JiraStatusSchema = z.object({
  id: Id,
  name: z.string(),
  statusCategory: z.object({ key: z.string() }),
});
export const JiraUserSchema = z.object({ accountId: Id, displayName: z.string().default('') });

export const JiraIssueSchema = z.object({
  id: Id,
  key: z.string().min(1).max(64),
  fields: z.object({
    summary: z.string(),
    description: z.unknown(),
    status: JiraStatusSchema,
    resolution: z.object({ name: z.string() }).nullish(),
    priority: z.object({ name: z.string() }).nullish(),
    labels: z.array(z.string()).default([]),
    duedate: z.iso.date().nullish(),
    assignee: JiraUserSchema.nullish(),
    created: Time,
    updated: Time,
    project: z.object({ id: Id }),
  }),
  changelog: z
    .object({
      histories: z.array(
        z.object({
          created: Time,
          items: z.array(z.object({ field: z.string(), fieldId: z.string().optional() })),
        }),
      ),
    })
    .optional(),
});

export const JiraCommentSchema = z.object({
  id: Id,
  author: z.object({ displayName: z.string() }).nullish(),
  body: z.unknown(),
  created: Time,
  properties: z.array(z.object({ key: z.string(), value: z.unknown() })).optional(),
});

const CHANGED: Readonly<Record<string, IssueField>> = {
  status: 'state',
  summary: 'title',
  description: 'description',
  priority: 'priority',
  duedate: 'due',
  labels: 'labels',
  assignee: 'assignee',
};

export function jiraComment(comment: z.infer<typeof JiraCommentSchema>): UpstreamComment {
  const marker = comment.properties?.find(({ key }) => key === MARKER)?.value;
  return {
    id: comment.id,
    author: comment.author?.displayName ?? 'Jira',
    text: adfToMarkdown(comment.body),
    at: comment.created,
    ...(typeof marker === 'string' ? { marker } : {}),
  };
}

export function jiraIssue(
  site: string,
  { id, key, fields, changelog }: z.infer<typeof JiraIssueSchema>,
  comments: readonly z.infer<typeof JiraCommentSchema>[],
): UpstreamIssue {
  const { status, assignee } = fields;
  return {
    id,
    ref: `jira:${site}:${id}`,
    key,
    url: `https://${site}/browse/${key}`,
    scopeId: fields.project.id,
    title: fields.summary,
    description: adfToMarkdown(fields.description),
    state: {
      id: status.id,
      name: status.name,
      type: status.statusCategory.key,
      resolution: fields.resolution?.name,
    },
    priority: jiraPriority(fields.priority?.name),
    labels: fields.labels,
    due: fields.duedate ?? null,
    assignee: assignee ? { id: assignee.accountId, name: assignee.displayName } : null,
    createdAt: fields.created,
    updatedAt: fields.updated,
    times: newest(
      (changelog?.histories ?? []).flatMap(({ created, items }) =>
        items.flatMap((item) => {
          const field = CHANGED[item.fieldId ?? item.field];
          return field ? [[field, created] as const] : [];
        }),
      ),
    ),
    gone: false,
    comments: comments.map(jiraComment).sort((a, b) => a.at - b.at),
  };
}
