import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunState } from '@koda/contracts/entities/session';
import { migratedTestDb } from '../../db/testing';
import type { RunEventName } from './ports';
import { COMMAND_EVENTS, TRANSITIONS, type Row, type RunSnapshot } from './table';
import { engineHarness, type EngineHarness } from './testing';

let h: EngineHarness;
let conversationId: string;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  conversationId = h.addAgent('Ada', { taskLimit: 8 }).conversationId;
});
afterEach(() => h.close());

const STATES: RunState[] = [
  'queued',
  'running',
  'waiting_approval',
  'waiting_input',
  'paused',
  'held',
  'interrupted',
  'completed',
  'failed',
  'cancelled',
];
const EVENTS = [...new Set(TRANSITIONS.map((r) => r.event))] as RunEventName[];
// The allowed matrix creates independent runs because each case can mutate its source.
const EXHAUSTIVE = { timeout: 30_000 };

/** A run of the harness put directly into `state` (the row under test's source). */
function runIn(state: RunState, snapshot: Partial<RunSnapshot> = {}, hold?: string): string {
  // Earlier runs end first, so each case starts with every slot free.
  h.db.write((tx) =>
    tx.conn
      .prepare(
        `update runs set status = 'cancelled', hold_reason = null
          where status not in ('completed', 'failed', 'cancelled')`,
      )
      .run(),
  );
  const { runId } = h.send(conversationId, 'go');
  const resumeTo = snapshot.resumeTo ?? (state === 'paused' ? 'queued' : null);
  h.db.write((tx) => {
    tx.conn
      .prepare(
        `update runs set status = ?, hold_reason = ?, resume_to = ?, pause_requested = ?,
           runtime = ? where id = ?`,
      )
      .run(
        state,
        state === 'held' ? (hold ?? snapshot.holdReason ?? 'task-limit') : null,
        resumeTo,
        snapshot.pauseRequested ? 1 : 0,
        snapshot.runtime ?? 'native',
        runId,
      );
    if (snapshot.hasUnknownStep) {
      const session = tx.conn
        .prepare('select session_id from runs where id = ?')
        .pluck()
        .get(runId);
      tx.conn
        .prepare(
          `insert into steps (id, run_id, session_id, ord, kind, status, created_at)
           values (?, ?, ?, 0, 'tool', 'unknown', 0)`,
        )
        .run(h.ids.next('stp'), runId, session);
    }
  });
  return runId;
}

function covered(state: RunState, event: RunEventName): boolean {
  return TRANSITIONS.some((r) => r.event === event && r.from.includes(state));
}

const sources = (row: Row) => row.from.filter((s): s is RunState => s !== 'new');

describe('the run state machine (L06 §4.1)', () => {
  it('L06 AC 5: every row of the table applies with its sample facts', EXHAUSTIVE, () => {
    let exercised = 0;
    for (const row of TRANSITIONS) {
      for (const from of sources(row)) {
        const runId = runIn(from, row.sample?.snapshot, row.hold);
        const { snapshot: _snapshot, ...facts } = row.sample ?? {};
        const before = h.status(runId);
        const apply = () => h.core.transitions.apply(runId, row.event, 'local-desktop', facts);
        const target = row.to(
          {
            state: from,
            holdReason: null,
            resumeTo: null,
            pauseRequested: false,
            runtime: 'native',
            hasUnknownStep: false,
            ...row.sample?.snapshot,
          },
          { killEngaged: false, ...facts },
        );
        if ('refuse' in target) {
          expect(apply, `row ${row.id} from ${from}`).toThrow(
            expect.objectContaining({ code: target.refuse }),
          );
          expect(h.status(runId)).toBe(before);
        } else {
          const result = apply();
          expect(result.row, `row ${row.id} from ${from}`).toBe(row.id);
          expect(h.status(runId), `row ${row.id} from ${from}`).toBe(target.state);
        }
        exercised += 1;
      }
    }
    expect(exercised).toBeGreaterThan(TRANSITIONS.length);
  });

  it('L06 AC 5: commands for pairs not in the table fail run.invalid_transition; system events change nothing', () => {
    const changes = h.db.conn.prepare('select total_changes()').pluck();
    for (const state of STATES) {
      const runId = runIn(state);
      const before = changes.get();
      for (const event of EVENTS) {
        if (covered(state, event)) continue;
        if (COMMAND_EVENTS.has(event)) {
          expect(
            () => h.core.transitions.apply(runId, event, 'local-desktop'),
            `${state}/${event}`,
          ).toThrow(expect.objectContaining({ code: 'run.invalid_transition' }));
        } else {
          expect(h.core.transitions.apply(runId, event, 'system').row).toBeNull();
        }
        expect(h.status(runId), `${state}/${event}`).toBe(state);
        expect(changes.get(), `${state}/${event} wrote to SQLite`).toBe(before);
      }
    }
  });

  it('L06 AC 5: row 2 waits while the session copy is running (copy_state = copying)', () => {
    const { runId } = h.send(conversationId, 'first');
    h.core.transitions.apply(runId, 'final', 'system');
    h.db.write((tx) =>
      tx.conn
        .prepare("update sessions set copy_state = 'copying' where conversation_id = ?")
        .run(conversationId),
    );
    const next = h.send(conversationId, 'second');
    expect(next.disposition).toBe('queued');
    expect(h.status(next.runId)).toBe('queued');
    h.db.write((tx) =>
      tx.conn
        .prepare("update sessions set copy_state = 'done' where conversation_id = ?")
        .run(conversationId),
    );
    h.core.scheduler.pass();
    expect(h.status(next.runId)).toBe('running');
  });

  it('R5859: the last of several waits moves the turn of a CLI, whichever kind it was', () => {
    const external = { runtime: 'external' } as const;
    const cli = runIn('waiting_approval', external);
    h.core.transitions.apply(cli, 'input_expired', 'system');
    expect(h.status(cli)).toBe('running');
    const expired = runIn('waiting_input', external);
    h.core.transitions.apply(expired, 'approval_expired', 'system');
    expect(h.run(expired)).toMatchObject({ status: 'held', hold_reason: 'approval-expired' });
    const native = runIn('waiting_approval');
    h.core.transitions.apply(native, 'input_expired', 'system');
    expect(h.status(native)).toBe('waiting_approval');
  });

  it('kill switch: park rows end paused(resume_to queued), refuse rows fail guardrail.killed', () => {
    const running = runIn('waiting_approval');
    h.engage(true);
    h.core.transitions.apply(running, 'answered', 'local-desktop');
    expect(h.run(running)).toMatchObject({ status: 'paused', resume_to: 'queued' });
    expect(() => h.core.transitions.apply(running, 'resume', 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'guardrail.killed' }),
    );
    expect(h.status(running)).toBe('paused');
  });

  it('writes run.state_changed and the persisted run.* event with the transition', () => {
    const { runId } = h.send(conversationId, 'go');
    h.core.transitions.apply(runId, 'final', 'system');
    const types = h.db.conn
      .prepare('select type from session_events where run_id = ? order by seq')
      .pluck()
      .all(runId);
    expect(types).toEqual(['run.queued', 'run.state_changed', 'run.state_changed']);
    const names = h.db.conn
      .prepare("select name from events where name like 'run.%' order by seq")
      .pluck()
      .all();
    expect(names).toEqual(['run.queued', 'run.started', 'run.completed']);
    expect(h.run(runId)).toMatchObject({ status: 'completed', boot_id: 'boot-1' });
  });
});

describe('holds (L06 §4.2)', () => {
  it('L06 AC 37: a condition hold is set at dispatch and cleared when the condition goes', () => {
    const { agentId } = h.addAgent('Bea');
    const cnv = h.extraConversation(agentId);
    for (const reason of ['credentials', 'storage', 'offline', 'agent-paused'] as const) {
      h.hold(agentId, reason);
      const sent = h.send(cnv, `x ${reason}`);
      expect(h.run(sent.runId), reason).toMatchObject({ status: 'held', hold_reason: reason });
      h.hold(agentId, null);
      h.core.scheduler.pass();
      expect(h.status(sent.runId), reason).toBe('running');
      h.core.transitions.apply(sent.runId, 'final', 'system');
    }
  });

  it('L06 AC 37: usage-limit, budget and approval-expired holds clear by their own events', () => {
    const usage = runIn('running');
    h.core.transitions.apply(usage, 'usage_limit', 'system');
    expect(h.run(usage)).toMatchObject({ status: 'held', hold_reason: 'usage-limit' });
    h.core.transitions.apply(usage, 'model_switched', 'local-desktop');
    expect(h.status(usage)).toBe('queued');

    const budget = runIn('running');
    h.core.transitions.apply(budget, 'budget_hold', 'system');
    expect(h.run(budget)).toMatchObject({ status: 'held', hold_reason: 'budget' });
    h.core.transitions.apply(budget, 'budget_clear', 'system');
    expect(h.status(budget)).toBe('queued');

    const expired = runIn('waiting_approval');
    h.core.transitions.apply(expired, 'approval_expired', 'system');
    expect(h.run(expired)).toMatchObject({ status: 'held', hold_reason: 'approval-expired' });
    h.core.transitions.apply(expired, 'retry', 'local-desktop', { approvalKind: 'tool' });
    expect(h.status(expired)).toBe('queued');
  });
});

describe('waitSeq of run.waiting and run.resumed (L17 §4.1)', () => {
  const stored = (runId: string) =>
    (
      h.db.conn
        .prepare(
          `select name, payload from events where entity_id = ?
              and name in ('run.waiting', 'run.resumed') order by seq`,
        )
        .all(runId) as { name: string; payload: string }[]
    ).map((row) => [row.name, (JSON.parse(row.payload) as { waitSeq?: number }).waitSeq]);

  it('numbers the waits of one run, also across a restart, and starts again for the next run', () => {
    const wait = (runId: string) => {
      h.core.transitions.apply(runId, 'approval_requested', 'system');
      h.core.transitions.apply(runId, 'answered', 'local-desktop', { slotFree: true });
    };
    const first = runIn('running');
    wait(first);
    // A second core over the same database remembers nothing the first one counted.
    const { agents } = h;
    h = engineHarness(h);
    for (const [id, agent] of agents) h.agents.set(id, agent);
    wait(first);
    expect(stored(first)).toEqual([
      ['run.waiting', 1],
      ['run.resumed', 1],
      ['run.waiting', 2],
      ['run.resumed', 2],
    ]);
    const next = runIn('running');
    wait(next);
    expect(stored(next)).toEqual([
      ['run.waiting', 1],
      ['run.resumed', 1],
    ]);
  });
});
