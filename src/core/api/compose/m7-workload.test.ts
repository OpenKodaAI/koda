import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { sample } from '../../../../test/fixtures/timing';
import { seedSession } from '../../db/testing';
import { testKernel } from '../../kernel/testing';
import { createInProcessClient, openTestCore } from '../testing';

/**
 * Run with KODA_WORK_BENCH=local. The budgets of L17 §8, L18 §8, L19 §8 and L25 §8 that a person
 * waits for, through the public procedures: 10,000 tasks with 200,000 events, 500 automations with
 * 20 runs each, 1,000 workers and 2,000 inbox items.
 */

const TASKS = 10_000;
const local = process.env['KODA_WORK_BENCH'] === 'local';
const pad = (n: number) => String(n).padStart(26, '0');
const tsk = (n: number) => `tsk_${pad(n)}` as const;
const say = (name: string, facts: object) => {
  console.warn(`[work] ${name}`, JSON.stringify(facts));
};

let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
let ids: ReturnType<typeof seedSession>;
beforeEach(() => {
  if (!local) return;
  t = openTestCore();
  client = createInProcessClient(t.core, 'local-desktop');
  ids = seedSession(t.core.db, testKernel().ids);
});
afterEach(() => {
  if (local) t.close();
});

const STATES = ['backlog', 'planned', 'in-progress', 'in-review', 'done'] as const;

function seedTasks(): void {
  t.core.db.write((tx) => {
    const task = tx.conn.prepare(
      `insert into tasks (id, key_n, title, description, state_id, status, rank, priority,
         assignee_agent_id, origin_principal, created_at, updated_at, closed_at)
       values (?, ?, ?, ?, ?, ?, ?, 'medium', ?, 'local-desktop', ?, ?, ?)`,
    );
    const label = tx.conn.prepare(
      'insert into task_labels (task_id, name, position) values (?, ?, ?)',
    );
    const event = tx.conn.prepare(
      `insert into task_events (id, task_id, at, actor_kind, code, text) values (?, ?, ?, 'user', ?, ?)`,
    );
    for (let n = 1; n <= TASKS; n += 1) {
      const id = tsk(n);
      const state = STATES[n % STATES.length] ?? 'planned';
      const at = n * 60_000;
      task.run(
        id,
        n,
        `Repair the harbour light ${String(n)}`,
        'The lamp of the north pier flickers when the wind turns to the west. '.repeat(4),
        state,
        state,
        `U${String(n).padStart(7, '0')}`,
        n % 3 ? null : ids.agentId,
        at,
        at,
        state === 'done' ? at : null,
      );
      label.run(id, `area-${String(n % 12)}`, 0);
      label.run(id, 'harbour', 1);
      for (let e = 0; e < 20; e += 1)
        event.run(
          `tev_${pad(n * 20 + e)}`,
          id,
          at + e,
          e % 5 ? '::priority:high' : '::comment',
          e % 5 ? null : 'Looked at it today',
        );
    }
    tx.conn.prepare('update task_key_counter set last_n = ?').run(TASKS);
    // One change for each task, as an import writes them: the search index follows the feed.
    t.core.feed.append(
      tx,
      Array.from({ length: TASKS }, (_, n) => ({
        topic: 'tasks' as const,
        entityId: tsk(n + 1),
        op: 'upsert' as const,
      })),
    );
  });
}

/** The word at a place of the frequency list: the first is in most texts. */
const wordAt = (rank: number): string => {
  let out = '';
  for (let rest = rank + 1; rest > 0; rest = Math.floor(rest / 20))
    out += 'bcdfghjklmnpqrstvwxz'.charAt(rest % 20) + 'aeiou'.charAt(rest % 5);
  return out;
};

describe.runIf(local)('the budgets of the work milestone', () => {
  it('L17 §8, L25 §8: a board of ten thousand tasks', { timeout: 180_000 }, async () => {
    seedTasks();
    const list = await sample(40, () => client.tasks.list({}));
    say('tasks.list, first page', list);
    say(
      'tasks.list, one column',
      await sample(40, () => client.tasks.list({ filters: { states: ['planned'] } })),
    );
    const counts = await sample(40, () => client.tasks.counts({}));
    say('tasks.counts', counts);
    let n = 0;
    const next = () => tsk(((n += 1) % 600) * 15 + 1);
    const move = await sample(60, () =>
      client.tasks.move({ id: next(), stateId: 'in-progress', beforeId: null }),
    );
    say('tasks.move', move);
    const update = await sample(60, () =>
      client.tasks.update({ id: next(), patch: { priority: 'high' } }),
    );
    say('tasks.update', update);
    expect(list.p95).toBeLessThanOrEqual(40);
    expect(counts.p95).toBeLessThanOrEqual(15);
    expect(move.median).toBeLessThanOrEqual(5);
    expect(update.median).toBeLessThanOrEqual(5);
  });

  it('L25 §8: a search over 100,000 messages', { timeout: 180_000 }, async () => {
    t.core.db.write(({ conn }) => {
      const doc = conn.prepare(
        `insert into search_docs (kind, entity_id, parent_id, title, body, keywords, updated_at)
         values (?, ?, ?, ?, ?, ?, ?)`,
      );
      // A few words are in most texts and most words are in a few, as in a real language.
      let seed = 7;
      const next = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
      const word = () => wordAt(Math.floor(8_000 * next() ** 4));
      const text = (count: number) => Array.from({ length: count }, word).join(' ');
      for (let n = 0; n < 500; n += 1)
        doc.run('agent', `agt_${pad(n)}`, null, `Keeper ${String(n)}`, text(40), 'harbour', n);
      for (let n = 0; n < TASKS; n += 1)
        doc.run(
          'task',
          tsk(n),
          null,
          `Repair the harbour light ${String(n)}`,
          text(60),
          `KODA-${String(n)} harbour`,
          n,
        );
      for (let n = 0; n < 1_000; n += 1)
        doc.run('conversation', `cnv_${pad(n)}`, null, `Harbour round ${String(n)}`, '', '', n);
      for (let n = 0; n < 100_000; n += 1)
        doc.run('message', `msg_${pad(n)}`, `cnv_${pad(n % 1_000)}`, '', text(40), '', n);
    });
    const all: number[] = [];
    const queries = {
      'a title word': 'harbour light',
      'a key': 'KODA-4711',
      'the most common word': wordAt(0),
      'two common words': `${wordAt(3)} ${wordAt(9)}`,
      'a usual word': wordAt(120),
      'two usual words': `${wordAt(200)} ${wordAt(400)}`,
      'a rare word': wordAt(6_000),
      'two letters': wordAt(120).slice(0, 2),
    };
    for (const [name, q] of Object.entries(queries)) {
      const one = await sample(20, () => client.search.query({ q }));
      const found = t.core.db.conn
        .prepare('select count(*) from search_fts where search_fts match ?')
        .pluck()
        .get(q.includes('-') ? '"KODA-4711"' : q.replaceAll(/(\S+)/g, '"$1"*'));
      say(`search.query, ${name}: ${q} in ${String(found)} texts`, one);
      all.push(one.p95 ?? Number.POSITIVE_INFINITY);
    }
    expect(Math.max(...all)).toBeLessThanOrEqual(50);
  });

  it('L18 §8: five hundred automations with their runs', { timeout: 60_000 }, async () => {
    t.core.db.write(({ conn }) => {
      const automation = conn.prepare(
        `insert into automations (id, owner_kind, agent_id, name, prompt, trigger_kind, cron, tz,
           overlap, next_run_at, created_at, updated_at)
         values (?, 'workspace', ?, ?, 'Write the digest', 'schedule', '0 9 * * *', 'UTC', 'skip',
           ?, ?, ?)`,
      );
      const run = conn.prepare(
        `insert into automation_runs (id, automation_id, cause, scheduled_at, status, created_at,
           started_at, ended_at, summary)
         values (?, ?, 'schedule', ?, 'success', ?, ?, ?, 'The digest of the day')`,
      );
      for (let n = 0; n < 500; n += 1) {
        const id = `aut_${pad(n)}`;
        automation.run(id, ids.agentId, `Digest ${String(n)}`, 4_000_000_000_000, n, n);
        for (let r = 0; r < 20; r += 1) {
          const at = r * 86_400_000;
          run.run(`arn_${pad(n * 20 + r)}`, id, at, at, at, at + 5_000);
        }
      }
    });
    const list = await sample(40, () => client.automations.list({}));
    say('automations.list', list);
    say('automations.overview', await sample(40, () => client.automations.overview({})));
    expect(list.p95).toBeLessThanOrEqual(60);
  });

  it('L19 §8, L25 §8: a thousand workers and a full inbox', { timeout: 60_000 }, async () => {
    t.core.db.write(({ conn }) => {
      const run = conn.prepare(
        `insert into runs (id, conversation_id, session_id, agent_id, status, root_run_id, trigger,
           initiating_principal, queue_ord, runtime, model_id, provider_connection_id, effort,
           permission_mode, queued_at, updated_at)
         values (?, ?, ?, ?, 'completed', ?, 'delegate', 'local-desktop', ?, 'native', 'm', 'prv',
           'medium', 'ask', 0, 0)`,
      );
      const worker = conn.prepare(
        `insert into workers (run_id, worker_id, conversation_id, session_id, root_run_id, depth,
           origin, agent_id, name, provider_id, model_id, instruction, state, summary, started_at,
           ended_at)
         values (?, ?, ?, ?, ?, 1, 'delegate', ?, 'Ada', 'prv', 'm', 'Count the lamps', 'finished',
           'Twelve lamps', ?, ?)`,
      );
      for (let n = 0; n < 1_000; n += 1) {
        const id = `run_${pad(n)}`;
        run.run(id, ids.conversationId, ids.sessionId, ids.agentId, id, n);
        worker.run(id, id, ids.conversationId, ids.sessionId, id, ids.agentId, n, n);
      }
      const item = conn.prepare(
        `insert into inbox_items (id, kind, title_key, body_text, agent_id, href, event_seq, at,
           created_at)
         values (?, 'automation', 'inbox.automation_result', 'The digest of the day', ?, '/inbox', ?,
           ?, ?)`,
      );
      for (let n = 0; n < 2_000; n += 1) item.run(`inb_${pad(n)}`, ids.agentId, n, n, n);
    });
    const workers = await sample(40, () =>
      client.workers.list({ conversationId: ids.conversationId }),
    );
    say('workers.list', workers);
    const inbox = await sample(40, () => client.inbox.list({ filter: 'all' }));
    say('inbox.list', inbox);
    say('inbox.counts', await sample(40, () => client.inbox.counts({})));
    const needs = await sample(40, () => client.needsYou.count({}));
    say('needsYou.count', needs);
    expect(workers.p95).toBeLessThanOrEqual(20);
    expect(inbox.p95).toBeLessThanOrEqual(15);
    expect(needs.p95).toBeLessThanOrEqual(2);
  });
});
