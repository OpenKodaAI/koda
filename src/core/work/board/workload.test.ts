import { describe, expect, it } from 'vitest';
import { sample } from '../../../../test/fixtures/timing';
import { migratedTestDb, projectFixture } from '../../db/testing';
import { boardFixture, USER } from './testing';

/**
 * Run with KODA_WORK_BENCH=local. What an event costs its producer (L18 §8), and what a workflow
 * rule costs its consumer on a board of 10,000 tasks (L17 §8).
 */

const TASKS = 10_000;
const BURST = 1_000;
const local = process.env['KODA_WORK_BENCH'] === 'local';
const pad = (n: number) => String(n).padStart(26, '0');
const say = (name: string, facts: object) => {
  console.warn(`[work] ${name}`, JSON.stringify(facts));
};

describe.runIf(local)('events and rules', () => {
  it('L17 §8, L18 §8: an event and the rule that it fires', { timeout: 60_000 }, async () => {
    const t = migratedTestDb();
    const b = boardFixture(t);
    // A consumer begins at the event of its first start. Then it stops, to measure the producer alone.
    b.events.start();
    b.events.stop();
    const repoId = t.db.conn
      .prepare('select repo_id from worktrees where id = ?')
      .pluck()
      .get(projectFixture(t)) as `rep_${string}`;
    t.db.write(({ conn }) => {
      const task = conn.prepare(
        `insert into tasks (id, key_n, title, description, state_id, status, rank, priority,
           origin_principal, created_at, updated_at)
         values (?, ?, 'Repair the light', '', 'backlog', 'backlog', ?, 'medium', 'local-desktop', 0, 0)`,
      );
      const development = conn.prepare(
        `insert into task_development (task_id, repo_id, branch_name, updated_at) values (?, ?, ?, 0)`,
      );
      for (let n = 0; n < TASKS; n += 1) {
        task.run(`tsk_${pad(n)}`, n + 1, `U${String(n).padStart(7, '0')}`);
        development.run(`tsk_${pad(n)}`, repoId, `koda-${String(n)}`);
      }
    });
    await b.workflow.setRule({ trigger: 'branch-created', stateId: 'in-progress' }, USER);
    let n = 0;
    const emit = () =>
      b.emit('git.branch_created', {
        repoId,
        branch: `koda-${String((n += 1))}`,
        createdByKoda: true,
        dedupKey: `branch-${String(n)}`,
      });

    const empty = await sample(200, () =>
      t.db.write((tx) =>
        t.feed.append(tx, [{ topic: 'status', entityId: null, op: 'invalidate' }]),
      ),
    );
    say('a transaction without an event', empty);
    const emitted = await sample(200, emit);
    say('the same with an event', emitted);
    for (let i = 0; i < BURST; i += 1) emit();
    const start = performance.now();
    b.events.start();
    b.events.drain();
    const lag = performance.now() - start;
    say(`a backlog of ${String(n)} events, each with a rule`, { ms: lag });
    // The consumer runs as soon as the producer has committed.
    const fired = await sample(200, emit);
    say('the event and its rule', fired);
    expect(b.row(`tsk_${pad(BURST)}`)).toMatchObject({ state_id: 'in-progress' });
    expect(b.row(`tsk_${pad(n)}`)).toMatchObject({ state_id: 'in-progress' });
    b.events.stop();
    t.close();

    expect((emitted.median ?? 1) - (empty.median ?? 0)).toBeLessThanOrEqual(0.2);
    expect((fired.median ?? 9) - (emitted.median ?? 0)).toBeLessThanOrEqual(3);
    // At 100 events a second this backlog takes twelve seconds to arrive.
    expect(lag).toBeLessThanOrEqual(12_000);
  });
});
