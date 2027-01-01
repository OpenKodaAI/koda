import { forgeStatus } from '../code/profiles';
import { prKey } from '../code/shared';
import { isPullQuery, SEARCH_TITLE_MAX } from '@koda/contracts/lib/pull-query';
import { excerpt, messageMatches, searchableText } from './search-excerpts';
import { fuzzyMatch, wordPrefixMatch } from '@koda/contracts/lib/fuzzy';
import type { Agent } from '@koda/contracts/entities/agent';
import type { Conversation } from '@koda/contracts/entities/conversation';
import { fail, optionalKey, record, result } from '../kernel';
import type { MockContext, MockHandlers } from './types';

/** L25 §5.1 rule 6: 5 hits per group without a scope, 50 inside one. */
const UNSCOPED_LIMIT = 5;
const SCOPED_LIMIT = 50;
/** A query that is only a task key searches the tasks (R4265). */
const TASK_KEY = /^koda-[1-9][0-9]*$/i;
const PREFIXES: Record<string, string> = { '@': 'agents', '#': 'channels' };

interface Doc {
  kind: 'agent' | 'conversation' | 'artifact' | 'repo' | 'pull' | 'task' | 'automation';
  excerpt?: string;
  message?: boolean;
  entityId: string;
  title: string;
  body: string[];
  updatedAt?: string;
  href: string;
}

function agentDoc(agent: Agent): Doc {
  return {
    kind: 'agent',
    entityId: agent.id,
    title: agent.name,
    body: [agent.role, agent.description],
    updatedAt: agent.updatedAt,
    href: `/agents/${agent.id}`,
  };
}

function conversationDoc(row: Conversation): Doc {
  return {
    kind: 'conversation',
    entityId: row.id,
    title: row.kind === 'channel' ? `#${row.title}` : row.title,
    body: [row.preview, row.tag ?? ''],
    updatedAt: row.lastMessageAt ?? row.updatedAt,
    href: `/chat/${row.id}`,
  };
}

/** The real Core's tiers in small: fuzzy title matches first, then word-prefix body matches. */
function rank(text: string, docs: Doc[], channelsOnly: boolean) {
  const seen = new Set<string>();
  const length = text.replace(/\s+/g, '').length;
  return docs
    .filter((doc) => !channelsOnly || doc.title.startsWith('#'))
    .flatMap((doc) => {
      if (doc.kind === 'pull' && isPullQuery(text) && doc.entityId.endsWith(text))
        return [{ doc, ranges: [], score: 1000 }];
      if (doc.kind === 'task' && TASK_KEY.test(text) && doc.body[0] === text.toUpperCase())
        return [{ doc, ranges: [], score: 1000 }];
      const title = !doc.message && fuzzyMatch(text, doc.title);
      if (title && title.score >= length)
        return [{ doc, ranges: title.ranges, score: title.score }];
      const body = Math.max(-1, ...doc.body.map((part) => wordPrefixMatch(text, part) ?? -1));
      return body >= 0 ? [{ doc, ranges: [], score: body * (doc.message ? 0.7 : 0.5) }] : [];
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.doc.updatedAt ?? '').localeCompare(a.doc.updatedAt ?? '') ||
        a.doc.entityId.localeCompare(b.doc.entityId),
    )
    .filter(({ doc }) => {
      if (seen.has(doc.entityId)) return false;
      seen.add(doc.entityId);
      return true;
    });
}

function conversations(ctx: MockContext, text: string, scope?: string) {
  const docs: Doc[] = [];
  for (const row of ctx.state.conversations.values()) {
    if (row.hidden || row.status === 'archived') continue;
    const doc = conversationDoc(row);
    if (scope !== 'messages') docs.push(doc);
    const match = messageMatches(ctx, row.id, text);
    if (match)
      docs.push({
        ...doc,
        message: true,
        body: [match.body],
        excerpt: match.body,
        updatedAt: match.message.createdAt,
        href: doc.href + '?message=' + match.message.id,
      });
  }
  return docs;
}

function artifacts(ctx: MockContext) {
  const docs: Doc[] = [];
  for (const row of ctx.state.artifacts.values()) {
    const { id, title, agentId, state, updatedAt } = row.item;
    if (
      state !== 'present' ||
      !ctx.state.agents.some((a) => a.id === agentId && a.state !== 'archived')
    )
      continue;
    const body = searchableText(row);
    docs.push({
      kind: 'artifact',
      title,
      entityId: id,
      body: [body],
      excerpt: body,
      updatedAt,
      href: '/agents/' + agentId + '?artifact=' + id,
    });
  }
  return docs;
}

function tasks(ctx: MockContext): Doc[] {
  return ctx.state.work.rows.map(({ task }) => ({
    kind: 'task',
    entityId: task.id,
    title: task.title,
    body: [task.key, task.description, ...task.labels],
    updatedAt: task.updatedAt,
    href: '/tasks/' + task.id,
  }));
}

/** Routines are not indexed (L18 §3.4). */
function automations(ctx: MockContext): Doc[] {
  return ctx.state.automations.workspace().map((row) => ({
    kind: 'automation',
    entityId: row.id,
    title: row.name,
    body: [
      row.description,
      row.prompt,
      row.trigger.label,
      ctx.state.agents.find(({ id }) => id === row.agentId)?.name ?? '',
    ],
    updatedAt: row.updatedAt,
    href: '/automations/' + row.id,
  }));
}

function projects(ctx: MockContext) {
  const code = ctx.state.code;
  const accounts = new Map<string, string>();
  const docs: Doc[] = [];
  for (const repo of code.repos.values()) {
    docs.push({
      kind: 'repo',
      entityId: repo.id,
      title: (repo.owner + '/' + repo.name).slice(0, SEARCH_TITLE_MAX),
      body: repo.worktrees.filter((tree) => tree.state === 'ready').map((tree) => tree.branch),
      href: '/code/' + repo.id,
    });
    if (repo.trust !== 'trusted') continue;
    const status = forgeStatus(ctx, repo);
    if (status.state === 'ok' && status.account) accounts.set(repo.id, status.account.id);
  }
  const encoder = new TextEncoder();
  const prefix = new Uint8Array(4096);
  const decoder = new TextDecoder();
  for (const pull of code.pulls.values()) {
    const { repoId, number } = pull;
    const owner = accounts.get(repoId);
    if (!owner || owner !== code.pullAccounts.get(prKey(repoId, number))) continue;
    const { written } = encoder.encodeInto(pull.body, prefix);
    const excerpt = decoder.decode(prefix.subarray(0, written));
    docs.push({
      kind: 'pull',
      entityId: repoId + '#' + number,
      title: pull.title.slice(0, SEARCH_TITLE_MAX),
      body: ['#' + number, pull.author.name, pull.sourceBranch, ...pull.labels, excerpt],
      excerpt,
      updatedAt: pull.updatedAt,
      href: '/code/' + repoId + '/pulls/' + number,
    });
  }
  return docs;
}

function wanted(ctx: MockContext, text: string, scope?: string) {
  return [
    {
      id: 'agents',
      docs: () => ctx.state.agents.filter((a) => a.state !== 'archived').map(agentDoc),
      on: !scope || scope === 'agents',
    },
    {
      id: 'conversations',
      docs: () => conversations(ctx, text, scope),
      on: !scope || ['conversations', 'channels', 'messages'].includes(scope),
    },
    { id: 'tasks', docs: () => tasks(ctx), on: !scope || scope === 'tasks' },
    { id: 'automations', docs: () => automations(ctx), on: !scope || scope === 'automations' },
    { id: 'artifacts', docs: () => artifacts(ctx), on: !scope || scope === 'artifacts' },
    { id: 'projects', docs: () => projects(ctx), on: !scope || scope === 'projects' },
  ];
}
function query(input: Record<string, unknown>, ctx: MockContext) {
  if (typeof input.q !== 'string' || input.q.length < 1) fail('rpc.invalid_input', 'q');
  let scope = typeof input.scope === 'string' ? input.scope : undefined;
  let text = input.q.trim();
  if (!scope && isPullQuery(text)) scope = 'projects';
  if (!scope && TASK_KEY.test(text)) scope = 'tasks';
  const prefix = PREFIXES[text.charAt(0)];
  if (!scope && prefix) {
    scope = prefix;
    text = text.slice(1).trim();
  }
  if (!text) return { groups: [] };
  const limit =
    typeof input.limit === 'number' ? input.limit : scope ? SCOPED_LIMIT : UNSCOPED_LIMIT;
  const groups = wanted(ctx, text, scope)
    .filter((group) => group.on)
    .map((group) => {
      const ranked = rank(text, group.docs(), scope === 'channels');
      return {
        id: group.id,
        total: ranked.length,
        items: ranked.slice(0, limit).map(({ doc, ranges, score }) => ({
          id: `${doc.kind}:${doc.entityId}`,
          kind: doc.kind,
          entityId: doc.entityId,
          title: doc.title,
          ranges,
          ...excerpt(doc.excerpt, text, !!doc.message),
          ...(doc.updatedAt ? { at: doc.updatedAt } : {}),
          href: doc.href,
          score,
        })),
      };
    })
    .filter((group) => group.total > 0);
  return { groups };
}

export const searchHandlers: MockHandlers = {
  // Search scans the current rows on every query, so its index is already up to date.
  'search.rebuild': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'search.rebuild', () =>
      result({ ok: true }, ctx.kernel.head),
    ),
  'search.query': (input, ctx) => query(record(input), ctx),
};
