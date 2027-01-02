import { afterEach, beforeEach, expect, it } from 'vitest';
import type { InboxItem } from '@koda/contracts/entities/inbox';
import { parseEventPayload, type EventName } from '@koda/contracts/events';
import { createEventCursors, createEventStore, type JsonValue } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createInbox, createNeedsYou, type InboxService, type NeedsYouService } from '../../inbox';
import { inboxSourcesOf } from './needs-you';

/** The rest of the mapping of L25 §5.2 over the real tables (R4721–R4724): one event, one item. */

const id = (prefix: string, n: number) => `${prefix}_${String(n).padStart(26, '0')}`;
const ADA = id('agt', 1);
const BOB = id('agt', 2);
const PROVIDER = id('prv', 90);
const REPO = id('rep', 1);
const TREE = id('wtr', 1);
/** The one every agent has from the first start. */
const DAY_BUDGET = id('bud', 2);
const SHA = 'a'.repeat(40);
const DAY = 86_400_000;

let t: MigratedTestDb;
let inbox: InboxService;
let ny: NeedsYouService;
let viewing: string | undefined;

function sql(text: string, ...args: (string | number | null)[]) {
  t.db.write((tx) => tx.conn.prepare(text).run(...args));
}
function pull(number: number, state: string, author: string) {
  sql(
    `insert into forge_objects (repo_id, kind, key, state, sort_at, payload_json, fetched_at)
     values (?, 'pull', ?, ?, 0, ?, 0)`,
    REPO,
    `github:x:${number}`,
    state,
    JSON.stringify({ author: { name: author } }),
  );
}

beforeEach(() => {
  t = migratedTestDb();
  viewing = undefined;
  for (const [agent, name] of [
    [ADA, 'Ada'],
    [BOB, 'Bob'],
  ] as const)
    sql(
      `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, output_dir, sort_key, created_at, updated_at)
       values (?, ?, lower(?), 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
      agent,
      name,
      name,
    );
  sql(
    `insert into provider_connections (id, brand, name, created_at, updated_at)
     values (?, 'anthropic', 'Claude', 0, 0)`,
    PROVIDER,
  );
  sql(
    `insert into repos (id, path, name, owner, object_format, default_branch, created_at, updated_at)
     values (?, '/web', 'web', 'acme', 'sha1', 'main', 0, 0)`,
    REPO,
  );
  inbox = createInbox({ ...t, bus: { emit: () => {} } });
  inbox.attachNeedsYou();
  ny = createNeedsYou({
    ...t,
    cursors: createEventCursors(t),
    inbox,
    sources: inboxSourcesOf(t.db, {
      viewing: (href) => href === viewing,
      forgeLogin: () => 'Me',
    }),
    bus: { emit: () => {} },
    warn: (message, fields) => expect.fail(`${message} ${JSON.stringify(fields)}`),
    onFeedAppended: (handler) => t.bus.on('feed.appended', () => handler()),
  });
  ny.start();
});
afterEach(() => {
  ny.stop();
  inbox.stop();
  t.close();
});

function record(name: string, payload: Record<string, JsonValue>): void {
  const events = createEventStore(t);
  const valid = parseEventPayload(name as EventName, payload);
  if (!valid.success) expect.fail(`${name}: ${valid.error.message}`);
  t.clock.advance(1_000);
  t.db.write((tx) => {
    events.append(tx, { name, principal: 'system', payload });
    t.feed.append(tx, [{ topic: 'usage', entityId: null, op: 'invalidate' }]);
  });
}
const titleOf = (title: InboxItem['title']) =>
  'key' in title ? [title.key, ...Object.values(title.params ?? {})].join(' ') : title.raw;
/** `kind title href` of each item, oldest first; `(n)` for more than one occurrence. */
const items = (showRead = false) =>
  inbox
    .list({ filter: 'all', showRead: true })
    .items.filter((item) => showRead || !item.read)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map(
      ({ kind, title, href, count }) =>
        `${kind} ${titleOf(title)} ${href}${count > 1 ? ` (${count})` : ''}`,
    );

it('L25 AC 21, §5.2: a budget that is used up is a failure of its scope, and replaces the warning', () => {
  const warned = (agent: string) =>
    record('budget.warned', {
      budgetId: DAY_BUDGET,
      periodKey: `2026-12-29:${agent}`,
      spentMicroUsd: 1,
    });
  warned(ADA);
  warned(BOB);
  const reached = { budgetId: DAY_BUDGET, scope: 'agent-day' };
  record('budget.exceeded', { ...reached, agentId: ADA, runId: id('run', 1) });
  record('budget.exceeded', { budgetId: id('bud', 3), scope: 'workspace-month' });
  // That run is on hold and has its own item.
  record('budget.exceeded', { budgetId: id('bud', 1), scope: 'run', runId: id('run', 1) });
  expect(items()).toEqual([
    'failed inbox.budget_reached.agent-day agent-day Ada /reports (2)',
    'notice inbox.budget_warned.agent-day agent-day Bob /reports',
    'failed inbox.budget_reached.workspace-month workspace-month /reports',
  ]);
  const actions = inbox.list({ filter: 'all' }).items.map((item) => item.actions?.map((a) => a.id));
  expect(actions).toContainEqual(['open-budgets']);
});

it('L25 §5.2: the storage of an agent warns once per day, fails when full and ends with room', () => {
  const moved = (from: string, to: string) =>
    record('agent.storage_status_changed', { agentId: ADA, from, to });
  moved('ok', 'near');
  expect(items()).toEqual([`notice inbox.storage_warning Ada /agents/${ADA}`]);
  moved('near', 'ok');
  moved('ok', 'near');
  expect(items()).toEqual([]);
  moved('near', 'full');
  expect(items()).toEqual([`failed inbox.storage_exceeded Ada /agents/${ADA}`]);
  moved('full', 'near');
  expect(items()).toEqual([]);
  t.clock.advance(DAY);
  moved('near', 'ok');
  moved('ok', 'near');
  expect(items()).toEqual([`notice inbox.storage_warning Ada /agents/${ADA}`]);
  record('agent.output_dir_unavailable', { agentId: ADA });
  expect(items()).toContain(`failed inbox.storage_dir_unavailable Ada /agents/${ADA}`);
});

it('L25 §5.2: Koda tells about its own storage, and a backup that works ends the failure', () => {
  record('storage.disk_low', { freeBytes: 1 });
  record('storage.integrity_failed', { check: 'quick', detailKey: 'storage.integrity_failed' });
  record('storage.backup_failed', { code: 'storage.disk_full' });
  record('storage.imported', { disabledCount: 0 });
  record('storage.imported', { disabledCount: 3 });
  // Two tables, and still one review.
  for (const table of ['agents', 'settings'])
    record('row_mac.invalid', {
      table,
      id: 'a',
      cause: 'mac_mismatch',
      action: 'reset_to_default',
      found: {},
    });
  expect(items()).toEqual([
    'notice inbox.disk_low /settings/privacy',
    'failed inbox.storage_integrity /settings/privacy',
    'failed inbox.backup_failed /settings/privacy',
    'notice inbox.import_report 3 /settings/privacy',
    'failed inbox.integrity_failed /settings/safety?show=integrity (2)',
  ]);
  record('storage.backup_created', { kind: 'daily', bytes: 1 });
  expect(items()).not.toContain('failed inbox.backup_failed /settings/privacy');
  expect(items()).toContain('notice inbox.disk_low /settings/privacy');
  record('storage.disk_recovered', { freeBytes: 3 * 1024 ** 3 });
  expect(items()).not.toContain('notice inbox.disk_low /settings/privacy');
});

it('L25 §5.2: a source, an index, a key and a worktree that need a look', () => {
  const source = (n: number, status: string) => {
    sql(
      `insert into knowledge_items (id, agent_id, kind, origin, name, location, status, added_at, updated_at)
       values (?, ?, 'link', 'url', 'Docs', 'https://x.test', ?, 0, 0)`,
      id('kno', n),
      ADA,
      status,
    );
    return { itemId: id('kno', n), agentId: ADA };
  };
  record('knowledge.index_failed', { ...source(1, 'failed'), code: 'net.timeout' });
  record('knowledge.budget_paused', { ...source(2, 'paused'), reason: 'confirm' });
  // Tried again before it was read.
  record('knowledge.index_failed', { ...source(3, 'queued'), code: 'net.timeout' });
  sql(
    `insert into embedding_spaces (id, kind, model, model_revision, dimensions, recall_floor, vector_only_floor, state, paused_reason, created_at)
     values (?, 'local', 'm', '1', 384, 0, 0, 'building', 'budget', 0)`,
    id('ems', 1),
  );
  record('embedding.space_paused', { spaceId: id('ems', 1), reason: 'budget' });
  const rejected = {
    providerId: PROVIDER,
    credentialId: id('crd', 1),
    code: 'provider.auth_failed',
  };
  viewing = '/providers';
  record('provider.credential_failed', rejected);
  viewing = undefined;
  record('provider.credential_failed', rejected);
  record('worktree.setup_failed', { repoId: REPO, worktreeId: TREE });
  record('worktree.cleanup_scheduled', { repoId: REPO, worktreeId: TREE });
  expect(items()).toEqual([
    `failed inbox.index_failed Ada /agents/${ADA}`,
    `notice inbox.knowledge_paused Ada /agents/${ADA}`,
    'notice inbox.embedding_paused.budget budget /settings/memory',
    'failed inbox.provider_auth Claude /providers',
    `failed inbox.worktree_setup_failed web /code/${REPO}`,
    `notice inbox.worktree_cleanup web /code/${REPO}`,
  ]);
});

it('L25 §5.2: pull requests that want the user, until the user answered or they are closed', () => {
  const event = (name: string, number: number, more: Record<string, JsonValue>) =>
    record(name, {
      repoId: REPO,
      number,
      createdByKoda: false,
      headSha: SHA,
      branch: 'topic',
      state: 'open',
      authorLogin: 'x',
      reviewDecision: 'changes-requested',
      dedupKey: `${name}:${number}:${t.clock.now()}`,
      ...more,
    });
  const review = (number: number, reviewer: string, state: string) =>
    event('pr.review_submitted', number, { reviewer, state, reviewId: '1' });
  pull(1, 'open', 'kim');
  pull(2, 'open', 'me');
  pull(3, 'merged', 'me');
  event('pr.review_requested', 1, { reviewer: 'me' });
  event('pr.review_requested', 2, { reviewer: 'kim' });
  review(2, 'kim', 'changes_requested');
  review(1, 'kim', 'changes_requested');
  // Known only after it was merged: the old review asks for nothing.
  review(3, 'kim', 'changes_requested');
  expect(items()).toEqual([
    `review inbox.review_requested 1 /code/${REPO}/pulls/1`,
    `review inbox.changes_requested 2 kim /code/${REPO}/pulls/2`,
  ]);
  // R4748: an answer below the review is a comment of the author, and changes nothing.
  review(2, 'Me', 'commented');
  review(1, 'Me', 'approved');
  event('pr.merged', 1, { state: 'merged' });
  expect(items()).toEqual([`review inbox.changes_requested 2 kim /code/${REPO}/pulls/2`]);
  event('pr.merged', 2, { state: 'merged', createdByKoda: true, agentId: ADA });
  expect(items()).toEqual([`finished inbox.pr_merged 2 /code/${REPO}/pulls/2 (2)`]);
  event('pr.closed', 2, { state: 'closed' });
  // What is over leaves the inbox, also from "Earlier" (ADR 0213).
  expect(items(true)).toEqual([]);
});
