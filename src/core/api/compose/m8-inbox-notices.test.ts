import { afterEach, beforeEach, expect, it } from 'vitest';
import { createEventCursors, createEventStore, type JsonValue } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createInbox, createNeedsYou, type InboxService, type NeedsYouService } from '../../inbox';
import { inboxSourcesOf } from './needs-you';

/** The notices of L25 §5.2 over the real tables (AC 21, R4664): each stored event, one item. */

const id = (prefix: string, n: number) => `${prefix}_${String(n).padStart(26, '0')}`;
const AGENT = id('agt', 1);
const PROVIDER = id('prv', 90);
const CREDENTIAL = id('crd', 1);
const SKILL = id('skl', 90);
const OWN_SKILL = id('skl', 91);
const RUN_BUDGET = id('bud', 1);
const DAY_BUDGET = id('bud', 2);
const MONTH_BUDGET = id('bud', 3);
const OLD = `${PROVIDER}:old-model`;
const NEW = `${PROVIDER}:new-model`;

let t: MigratedTestDb;
let inbox: InboxService;
let ny: NeedsYouService;

beforeEach(() => {
  t = migratedTestDb();
  t.db.write((tx) => {
    const run = (sql: string, ...args: (string | number | null)[]) =>
      tx.conn.prepare(sql).run(...args);
    run(
      `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, output_dir, sort_key, created_at, updated_at)
       values (?, 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
      AGENT,
    );
    run(
      `insert into provider_connections (id, brand, name, created_at, updated_at)
       values (?, 'anthropic', 'Claude', 0, 0)`,
      PROVIDER,
    );
    for (const [model, name] of [
      [OLD, 'Old Model'],
      [NEW, 'New Model'],
    ] as const)
      run(
        `insert into models (id, connection_id, slug, profile_json, profile_source, enabled, synced_at)
         values (?, ?, ?, ?, 'catalogue', 1, 0)`,
        model,
        PROVIDER,
        model.split(':')[1] ?? '',
        JSON.stringify({ name }),
      );
    for (const [skill, scope, agent] of [
      [SKILL, 'global', null],
      [OWN_SKILL, 'agent', AGENT],
    ] as const)
      run(
        `insert into skills (id, name, scope, agent_id, source, created_at, updated_at)
         values (?, 'release-notes', ?, ?, 'custom', 0, 0)`,
        skill,
        scope,
        agent,
      );
    run(
      `insert into budgets (id, scope, limit_micro_usd, basis, created_at, updated_at)
       values (?, 'workspace-month', 1000000, 'billable', 0, 0)`,
      MONTH_BUDGET,
    );
  });
  inbox = createInbox({ ...t, bus: { emit: () => {} } });
  inbox.attachNeedsYou();
  ny = createNeedsYou({
    ...t,
    cursors: createEventCursors(t),
    inbox,
    sources: inboxSourcesOf(t.db),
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
  t.clock.advance(1_000);
  t.db.write((tx) => {
    events.append(tx, { name, principal: 'local-desktop', payload });
    t.feed.append(tx, [{ topic: 'usage', entityId: null, op: 'invalidate' }]);
  });
}
const items = () => inbox.list({ filter: 'all', showRead: true }).items;
const keys = () =>
  t.db.conn.prepare('select coalesce_key from inbox_items order by id').pluck().all();
const spent = (budgetId: string, periodKey: string) =>
  record('budget.warned', { budgetId, periodKey, spentMicroUsd: 1 });
const defaults = (role: string, fromModelId: string | null, toModelId: string | null) =>
  record('provider.defaults_changed', { role, fromModelId, toModelId });

it('L21 §5.11, L25 AC 21: an alert on a plan limit is a notice with the plan and the percentage', () => {
  record('usage_alert.triggered', {
    providerId: PROVIDER,
    credentialId: CREDENTIAL,
    windowKey: '5h',
    used: 0.85,
    threshold: 0.8,
  });
  expect(items()).toMatchObject([
    {
      kind: 'notice',
      href: '/providers',
      read: false,
      title: { key: 'inbox.usage_alert', params: { provider: 'Claude', percent: 85 } },
    },
  ]);
  expect(keys()).toEqual([`usage:${PROVIDER}:5h`]);
});

it('L25 AC 21: a budget that is nearly used says which one, and for a day of which agent', () => {
  spent(DAY_BUDGET, `2026-12-10:${AGENT}`);
  spent(MONTH_BUDGET, '2026-12');
  // The run is not there any more: there is nobody to name.
  spent(RUN_BUDGET, id('run', 7));
  expect(items().map(({ kind, href, title }) => ({ kind, href, title }))).toEqual([
    {
      kind: 'notice',
      href: '/reports',
      title: { key: 'inbox.budget_warned.workspace-month', params: { scope: 'workspace-month' } },
    },
    {
      kind: 'notice',
      href: '/reports',
      title: { key: 'inbox.budget_warned.agent-day', params: { scope: 'agent-day', agent: 'Ada' } },
    },
  ]);
  expect(keys()).toEqual([`budget:agent-day:${AGENT}`, 'budget:workspace-month']);
});

it('L25 AC 21: a default that moved because its model is gone names both models', () => {
  t.db.write((tx) => tx.conn.prepare('update models set enabled = 0 where id = ?').run(OLD));
  defaults('chat', OLD, NEW);
  t.db.write((tx) => tx.conn.prepare('delete from models where id = ?').run(OLD));
  defaults('title', OLD, null);
  expect(items().map(({ kind, href, title }) => ({ kind, href, title }))).toEqual([
    {
      kind: 'notice',
      href: '/providers',
      title: { key: 'inbox.defaults_cleared.title', params: { role: 'title', from: 'old-model' } },
    },
    {
      kind: 'notice',
      href: '/providers',
      title: {
        key: 'inbox.defaults_changed.chat',
        params: { role: 'chat', from: 'Old Model', to: 'New Model' },
      },
    },
  ]);
});

it('R4664: a default the user chose, and the first one of a workspace, are no news', () => {
  defaults('chat', OLD, NEW);
  defaults('coding', null, NEW);
  expect(items()).toEqual([]);
});

it('L25 AC 21: a skill edited outside Koda opens where the changes are kept or discarded', () => {
  record('skill.external_edit_detected', { skillId: OWN_SKILL, agentId: AGENT, root: '/w' });
  record('skill.external_edit_detected', { skillId: SKILL, root: '/w' });
  expect(items()).toMatchObject([
    {
      kind: 'notice',
      href: `/agents/skills?skill=${SKILL}`,
      title: { key: 'inbox.skill_external_edit', params: { skill: 'release-notes' } },
    },
    {
      kind: 'notice',
      href: `/agents/skills?skill=${OWN_SKILL}`,
      title: { params: { skill: 'release-notes', agent: 'Ada' } },
    },
  ]);
});
