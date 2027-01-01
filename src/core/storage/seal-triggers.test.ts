import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { hasTable } from './seal';
import { sealTriggers } from './seal-triggers';

/** L02 §4.4 step 4: a replaced database starts nothing for the time it was elsewhere. */

const NOW = 1_800_000_000_000;

function seeded() {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const { conn } = t.db;
  // The rows need no agents, accounts or conversations here.
  conn.pragma('foreign_keys = OFF');
  const insert = (table: string, row: Record<string, unknown>) => {
    const names = Object.keys(row);
    conn
      .prepare(
        `insert into ${table} (${names.join()}) values (${names.map((n) => '@' + n).join()})`,
      )
      .run(row);
  };
  const automation = {
    owner_kind: 'workspace',
    agent_id: 'agt_1',
    name: 'Rounds',
    prompt: 'Look',
    trigger_kind: 'schedule',
    cron: '0 * * * *',
    tz: 'UTC',
    overlap: 'skip',
    enabled: 1,
    paused_reason: null,
    author_kind: 'user',
    last_scheduled_at: 1,
    next_run_at: 2,
    destination_kind: 'none',
    created_at: 0,
    updated_at: 0,
  };
  insert('automations', { ...automation, id: 'aut_1' });
  insert('automations', {
    ...automation,
    id: 'rtn_1',
    owner_kind: 'agent',
    enabled: 0,
    paused_reason: 'user',
    next_run_at: null,
  });
  for (const [i, status] of ['queued', 'running', 'success'].entries())
    insert('automation_runs', {
      id: `arn_${i}`,
      automation_id: 'aut_1',
      cause: 'manual',
      status,
      created_at: 0,
      ended_at: status === 'success' ? 5 : null,
    });
  insert('event_subscriptions', {
    id: 'evs_1',
    source: 'github',
    account_id: 'acc_1',
    resource: 'repo:a',
    token: 't'.repeat(43),
    scheme: 'github',
    registration: 'manual',
    reachability: 'tunnel',
    state: 'verified',
    created_at: 0,
  });
  insert('task_source_links', {
    id: 'tsl_1',
    account_id: 'acc_1',
    source: 'linear',
    scope_kind: 'linear-team',
    scope_id: 'team-1',
    scope_name: 'Web',
    transport: 'api',
    two_way: 1,
    two_way_ack_at: 0,
    state_map: '{}',
    created_at: 0,
    updated_at: 0,
  });
  insert('task_events', {
    id: 'tev_1',
    task_id: 'tsk_1',
    at: 0,
    actor_kind: 'user',
    code: '::comment',
    push_state: 'pending',
  });
  for (const [id, field, state, attempts] of [
    ['tso_1', 'title', 'sending', 2],
    ['tso_2', 'title', 'pending', 0],
    ['tso_3', 'priority', 'pending', 0],
    ['tso_4', 'comment', 'pending', 0],
    ['tso_5', 'description', 'awaiting-user', 0],
    ['tso_6', 'due', 'sent', 1],
  ])
    insert('task_sync_outbox', {
      id,
      task_id: 'tsk_1',
      link_id: 'tsl_1',
      field,
      state,
      attempts,
      value: JSON.stringify({ to: 'x', ...(field === 'comment' ? { eventId: 'tev_1' } : {}) }),
      value_hash: 'h',
      author: 'user',
      koda_at: 0,
      created_at: 0,
    });
  insert('kernel_meta', { key: 'intake.waiting', value: '["evt_1"]', updated_at: 0 });
  const seal = (source: 'restore' | 'import') =>
    sealTriggers(conn, (name) => hasTable(conn, name), { source, now: NOW });
  const all = (sql: string) => conn.prepare(sql).raw().all();
  return { seal, all, insert };
}

it('L18 AC 37: a restore moves every watermark to now and ends what was open', () => {
  const { seal, all } = seeded();
  expect(seal('restore')).toEqual([
    { kind: 'automation_runs', id: 'arn_0', labelKey: 'storage.import.work_cancelled' },
    { kind: 'automation_runs', id: 'arn_1', labelKey: 'storage.import.work_cancelled' },
  ]);
  expect(
    all(
      'select id, enabled, paused_reason, last_scheduled_at, next_run_at from automations order by id',
    ),
  ).toEqual([
    ['aut_1', 1, null, NOW, null],
    ['rtn_1', 0, 'user', NOW, null],
  ]);
  expect(all('select id, status, ended_at from automation_runs order by id')).toEqual([
    ['arn_0', 'cancelled', NOW],
    ['arn_1', 'cancelled', NOW],
    ['arn_2', 'success', 5],
  ]);
  expect(all('select state from event_subscriptions')).toEqual([['pending']]);
  expect(all("select 1 from kernel_meta where key = 'intake.waiting'")).toEqual([]);
  expect(all("select value from kernel_meta where key = 'task-runs.replacedAt'")).toEqual(
    all('select cast(coalesce(max(seq), 0) as text) from events'),
  );
});

it('L18 §5.2: an import also pauses every automation and gives up the addresses of vendors', () => {
  const { seal, all } = seeded();
  expect(seal('import').map(({ kind, id }) => `${kind} ${id}`)).toEqual([
    'automations aut_1',
    'automations rtn_1',
    'automation_runs arn_0',
    'automation_runs arn_1',
    'event_subscriptions evs_1',
    'task_source_links tsl_1',
  ]);
  expect(all('select enabled, paused_reason from automations')).toEqual([
    [0, 'import'],
    [0, 'import'],
  ]);
  expect(all('select 1 from event_subscriptions')).toEqual([]);
});

const PUSHES = 'select id, state, attempts from task_sync_outbox order by id';
it('L17 §4.6: after a restore each open push is one whose answer was lost', () => {
  const { seal, all } = seeded();
  seal('restore');
  expect(all(PUSHES)).toEqual([
    ['tso_1', 'sending', 2],
    ['tso_2', 'pending', 0],
    ['tso_3', 'sending', 1],
    ['tso_4', 'sending', 1],
    ['tso_5', 'awaiting-user', 0],
    ['tso_6', 'sent', 1],
  ]);
  expect(all('select state, two_way from task_source_links')).toEqual([['active', 1]]);
});

it('L17 §4.5: an import pauses every task link and gives up what it would send', () => {
  const { seal, all } = seeded();
  seal('import');
  expect((all(PUSHES) as [string, string][]).map(([, state]) => state)).toEqual([
    ...Array<string>(5).fill('dropped'),
    'sent',
  ]);
  expect(all('select state, paused_reason, two_way from task_source_links')).toEqual([
    ['paused', 'import', 0],
  ]);
  expect(all('select push_state from task_events')).toEqual([['koda-only']]);
});

it('L02 §4.4: a backup from before the automations has nothing to seal', () => {
  const { seal } = seeded();
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  expect(sealTriggers(t.db.conn, () => false, { source: 'import', now: NOW })).toEqual([]);
  expect(seal('restore')).not.toEqual([]);
});

it('L18 AC 79: no reply of an old chat and no read position survives a replacement', () => {
  for (const source of ['restore', 'import'] as const) {
    const { insert, seal, all } = seeded();
    for (const [i, id] of ['telegram', 'github'].entries())
      insert('integration_accounts', {
        id: `acc_${id}`,
        integration_id: id,
        external_id: String(i),
        name: id,
        handle: id,
        auth_method: 'token',
        connected_at: 0,
      });
    insert('bridge_pairings', {
      account_id: 'acc_telegram',
      external_user_id: '7',
      label: 'Ana',
      is_owner: 1,
      paired_at: 0,
    });
    for (const state of ['queued', 'sending', 'held', 'uncertain'])
      insert('bridge_replies', {
        run_id: `run_${state}`,
        account_id: 'acc_telegram',
        chat_id: '1',
        external_user_id: '7',
        reply_to: '5',
        message_id: `msg_${state}`,
        state,
        created_at: 0,
      });
    insert('bridge_inbox', {
      account_id: 'acc_telegram',
      message_id: '1:8',
      message: '{}',
      received_at: 0,
    });
    insert('bridge_cursors', { account_id: 'acc_telegram', channel: 'updates', position: '9' });
    const items = seal(source);
    expect(all('select * from bridge_replies')).toEqual([]);
    expect(all('select * from bridge_inbox')).toEqual([]);
    expect(all('select * from bridge_cursors')).toEqual([]);
    // Your own backup keeps who is paired. The archive of someone else loses it in `clearImported`.
    expect(all('select external_user_id from bridge_pairings')).toEqual([['7']]);
    expect(items.filter(({ kind }) => kind === 'integration_accounts')).toEqual(
      source === 'import'
        ? [
            {
              kind: 'integration_accounts',
              id: 'acc_telegram',
              labelKey: 'storage.import.bridge_pair_again',
            },
          ]
        : [],
    );
  }
});
