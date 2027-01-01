import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { AUTO_RESUME_WINDOW_MS } from './policy';
import { recoveryHarness } from './testing';

/**
 * L06 §6.1 boot recovery on S's engine (fake T, P, A ports): each step, in order, on runs left as
 * a Core of boot 1 would leave them, recovered by boot 2.
 */

let h: EngineHarness;
let r: ReturnType<typeof recoveryHarness>;
let dm: string;
let agentId: string;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  const ada = h.addAgent('Ada', { taskLimit: 8 });
  dm = ada.conversationId;
  agentId = ada.agentId;
  r = recoveryHarness(h);
});
afterEach(() => {
  r.rehydration.close();
  h.close();
});

/** The `autoResume` of each `run.interrupted` recorded for `runId`, oldest first. */
const announced = (runId: string) =>
  (
    h.db.conn
      .prepare(
        "select payload from events where name = 'run.interrupted' and entity_id = ? order by seq",
      )
      .pluck()
      .all(runId) as string[]
  ).map((p) => (JSON.parse(p) as { autoResume?: unknown }).autoResume);

const BOOT = { bootId: '2', previousShutdown: 'running' as const, previousBootStable: true };
const dmOf = () => h.extraConversation(agentId);

describe('boot recovery (L06 §6.1)', () => {
  it('step 1: reaps the orphans of earlier boots with the current boot id', async () => {
    const report = r.boot.recover(BOOT);
    expect(r.reaped).toEqual(['2']);
    await expect(report.reaped).resolves.toEqual({ reaped: [], skipped: [] });
  });

  it('R5500: a start finds what still streams without a look at the other messages', () => {
    const plans: string[] = [];
    h.db.observe({
      elapsed: () => 0,
      statement: (sql) => {
        if (sql.includes("r.status = 'streaming'")) plans.push(sql);
      },
      transaction: () => {},
    });
    r.boot.recover(BOOT);
    h.db.observe(undefined);
    expect(plans).toHaveLength(1);
    const plan = h.db.conn.prepare('explain query plan ' + plans[0]).all() as { detail: string }[];
    expect(plan[0]?.detail).toContain('messages_streaming');
  });

  it('step 2 (row 33): a running run of another boot is interrupted, recovery_count + 1', () => {
    const runId = r.runIn(dm, 'running');
    r.setAutoResume('off');
    const report = r.boot.recover(BOOT);
    expect(report.interrupted).toEqual([runId]);
    expect(h.run(runId)).toMatchObject({ status: 'interrupted', recovery_count: 1 });
    const changed = h.db.conn
      .prepare(
        "select payload from session_events where run_id = ? and type = 'run.state_changed' order by seq desc limit 1",
      )
      .pluck()
      .get(runId) as string;
    expect(JSON.parse(changed)).toMatchObject({ from: 'running', to: 'interrupted' });
  });

  it('step 3 (row 34): an external runtime waiting at boot is interrupted, its requests cancelled; it waits for the user', () => {
    const runId = r.runIn(dm, 'waiting_approval', { runtime: 'claude-cli' });
    const report = r.boot.recover(BOOT);
    expect(report.interrupted).toEqual([runId]);
    expect(report.resumed).toEqual([]);
    expect(h.status(runId)).toBe('interrupted');
    expect(r.cancelled).toEqual([runId]);
  });

  it('step 4: running calls are classified, pending ones cancelled; a native wait with one is interrupted (row 35)', () => {
    const running = r.runIn(dm, 'running');
    const send = r.callIn(running, { status: 'running', classes: ['send'], unknownClass: true });
    const read = r.callIn(running, { status: 'running', classes: ['read'] });
    const waiting = r.runIn(dmOf(), 'waiting_approval');
    const pending = r.callIn(waiting, { status: 'pending' });
    const untouched = r.runIn(dmOf(), 'waiting_approval');
    r.callIn(untouched, { status: 'awaiting_approval', approvalId: 'apr_x' });
    r.setAutoResume('off');
    const report = r.boot.recover(BOOT);
    expect(report.unknown).toEqual([send]);
    expect(report.failed).toEqual([read]);
    expect(report.cancelled).toEqual([pending]);
    expect(report.interrupted.sort()).toEqual([running, waiting].sort());
    expect(h.status(waiting)).toBe('interrupted');
    // L06 AC 38: a native wait whose calls were not classified survives the restart unchanged.
    expect(h.status(untouched)).toBe('waiting_approval');
    expect(report.rehydrated).toEqual([untouched]);
  });

  it('step 5: a retry boundary prevents an older snapshot from reappearing after a crash', () => {
    const runId = r.runIn(dm, 'running');
    const session = (h.run(runId) as { session_id: string }).session_id;
    const messageId = h.core.writer.startAgentMessage(runId, agentId);
    h.db.write((tx) => {
      const base = { principal: 'system' as const, runId, messageId };
      for (const [index, markdown] of ['preserved', 'failed', 'discarded'].entries()) {
        h.ctx.log.append(tx, session, {
          ...base,
          type: 'message.block_snapshot',
          payload: { messageId, index, block: { type: 'text', markdown } },
        });
      }
      h.ctx.log.append(tx, session, {
        ...base,
        type: 'message.blocks_discarded',
        payload: { messageId, fromIndex: 1, reason: 'retry' },
      });
      h.ctx.log.append(tx, session, {
        ...base,
        type: 'message.block_snapshot',
        payload: { messageId, index: 1, block: { type: 'text', markdown: 'new' } },
      });
    });
    r.setAutoResume('off');
    r.boot.recover(BOOT);
    const stored = h.db.conn
      .prepare('select blocks from messages where id = ?')
      .pluck()
      .get(messageId);
    expect(stored).toEqual(
      JSON.stringify(['preserved', 'new'].map((markdown) => ({ type: 'text', markdown }))),
    );
  });

  it('step 5: a running model step fails; its streaming message keeps the partial text, stopped', () => {
    const runId = r.runIn(dm, 'running');
    const run = h.run(runId) as { session_id: string; conversation_id: string };
    const messageId = h.core.writer.startAgentMessage(runId, agentId);
    const stepId = h.ids.next('stp');
    h.db.write((tx) => {
      tx.conn
        .prepare(
          `insert into steps (id, run_id, session_id, ord, kind, status, message_id, created_at)
           values (?, ?, ?, 0, 'model', 'running', ?, 0)`,
        )
        .run(stepId, runId, run.session_id, messageId);
      h.ctx.log.append(tx, run.session_id, {
        type: 'message.block_snapshot',
        principal: 'system',
        runId,
        messageId,
        payload: { messageId, index: 0, block: { type: 'text', markdown: 'Half a sent' } },
      });
    });
    r.setAutoResume('off');
    const report = r.boot.recover(BOOT);
    expect(report.modelSteps).toEqual([stepId]);
    expect(report.stoppedMessages).toEqual([messageId]);
    expect(
      h.db.conn
        .prepare('select status, error_code, blocks_end from steps where id = ?')
        .get(stepId),
    ).toEqual({ status: 'failed', error_code: 'run.interrupted', blocks_end: 1 });
    const message = h.db.conn
      .prepare('select status, blocks, text from messages where id = ?')
      .get(messageId) as { status: string; blocks: string; text: string };
    expect(message.status).toBe('stopped');
    expect(JSON.parse(message.blocks)).toEqual([{ type: 'text', markdown: 'Half a sent' }]);
    expect(message.text).toBe('Half a sent');
    const types = h.db.conn
      .prepare('select type from session_events where message_id = ? order by seq')
      .pluck()
      .all(messageId);
    expect(types).toEqual(['message.created', 'message.block_closed', 'message.completed']);
  });

  it('step 7: with `safe` an interrupted run without unknown steps is re-queued at the head and dispatched', () => {
    const runId = r.runIn(dm, 'running');
    r.callIn(runId, { status: 'running', classes: ['read'] });
    r.driver.started.length = 0;
    const report = r.boot.recover(BOOT);
    expect(report.resumed).toEqual([runId]);
    // Step 8: the scheduler's pass dispatches the re-queued head at once.
    expect(h.status(runId)).toBe('running');
    expect(r.driver.started).toEqual([runId]);
  });

  it('step 7: a run with an unknown step, a second crash, an unstable previous boot or an old interruption waits for the user', () => {
    const unknown = r.runIn(dm, 'running');
    r.callIn(unknown, { status: 'running', classes: ['send'], unknownClass: true });
    const twice = r.runIn(dmOf(), 'running', { recoveryCount: 1 });
    const report = r.boot.recover(BOOT);
    expect(report.resumed).toEqual([]);
    expect(h.status(unknown)).toBe('interrupted');
    expect(h.run(twice)).toMatchObject({ status: 'interrupted', recovery_count: 2 });

    const unstable = r.runIn(dmOf(), 'running', { bootId: '2' });
    expect(r.boot.recover({ ...BOOT, bootId: '3', previousBootStable: false }).resumed).toEqual([]);
    expect(h.status(unstable)).toBe('interrupted');

    const old = r.runIn(dmOf(), 'interrupted', {
      bootId: '3',
      interruptedAt: h.clock.now() - AUTO_RESUME_WINDOW_MS,
    });
    expect(r.boot.recover({ ...BOOT, bootId: '4' }).resumed).toEqual([]);
    expect(h.status(old)).toBe('interrupted');
  });

  it('step 7: runs interrupted by the previous graceful quit resume; ones left for the user at an earlier boot do not', () => {
    const quit = r.runIn(dm, 'interrupted', { bootId: '1', interruptedAt: h.clock.now() });
    const left = r.runIn(dmOf(), 'interrupted', {
      bootId: '0',
      interruptedAt: h.clock.now(),
      recoveryCount: 1,
    });
    const report = r.boot.recover({ ...BOOT, previousShutdown: 'clean' });
    expect(report.resumed).toEqual([quit]);
    expect(h.status(left)).toBe('interrupted');
  });

  it('step 7: nothing is re-queued with `off`, in safe mode or while the kill switch is engaged', () => {
    const off = r.runIn(dm, 'running');
    r.setAutoResume('off');
    expect(r.boot.recover(BOOT).resumed).toEqual([]);
    expect(h.status(off)).toBe('interrupted');

    r.setAutoResume('safe');
    const killed = r.runIn(dmOf(), 'running', { bootId: '2' });
    h.engage(true);
    expect(r.boot.recover({ ...BOOT, bootId: '3' }).resumed).toEqual([]);
    expect(h.status(killed)).toBe('interrupted');
    h.engage(false);

    const safe = recoveryHarness(h, { safeMode: true });
    const inSafe = safe.runIn(dmOf(), 'running', { bootId: '3' });
    expect(safe.boot.recover({ ...BOOT, bootId: '4' }).resumed).toEqual([]);
    expect(h.status(inSafe)).toBe('interrupted');
    safe.rehydration.close();
  });

  it('L06 AC 65 (b): a Core restart while the kill switch is engaged auto-resumes no interrupted run', () => {
    const runId = r.runIn(dm, 'running');
    r.callIn(runId, { status: 'running', classes: ['read'] });
    h.engage(true);
    const report = r.boot.recover(BOOT);
    expect(report.resumed).toEqual([]);
    expect(h.status(runId)).toBe('interrupted');
    expect(
      h.db.conn
        .prepare("select count(*) from runs where status in ('queued', 'running')")
        .pluck()
        .get(),
    ).toBe(0);
  });

  it('L06 AC 38 / row 38: resuming an interrupted run with an unknown step is refused run.outcome_unknown', () => {
    const runId = r.runIn(dm, 'running');
    r.callIn(runId, { status: 'running', classes: ['send'], unknownClass: true });
    r.boot.recover(BOOT);
    expect(() => h.core.commands.resume(runId, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'run.outcome_unknown' }),
    );
    expect(h.status(runId)).toBe('interrupted');
  });

  it('run.interrupted carries autoResume: true for a run step 7 re-queues, false for one left to the user (L06 §3.4, L25 §5.2)', () => {
    const resumes = r.runIn(dm, 'running');
    r.callIn(resumes, { status: 'running', classes: ['read'] });
    const unknown = r.runIn(dmOf(), 'running');
    r.callIn(unknown, { status: 'running', classes: ['send'], unknownClass: true });
    const external = r.runIn(dmOf(), 'waiting_approval', { runtime: 'claude-cli' });
    const report = r.boot.recover(BOOT);
    expect(report.resumed).toEqual([resumes]);
    expect(announced(resumes)).toEqual([true]);
    expect(announced(unknown)).toEqual([false]);
    expect(announced(external)).toEqual([false]);
  });

  it('a quit forecasts the resume; a boot that does not re-queue the run announces it again with autoResume: false', () => {
    const quitOk = r.runIn(dm, 'running', { bootId: '1' });
    const quitUnknown = r.runIn(dmOf(), 'running', { bootId: '1' });
    r.callIn(quitUnknown, { status: 'running', classes: ['send'], unknownClass: true });
    h.core.transitions.apply(quitOk, 'quit', 'system');
    h.core.transitions.apply(quitUnknown, 'quit', 'system');
    expect(announced(quitOk)).toEqual([true]);
    expect(announced(quitUnknown)).toEqual([false]);

    // The next boot finds the kill switch engaged: nothing resumes, the forecast is corrected.
    h.engage(true);
    const report = r.boot.recover({ ...BOOT, previousShutdown: 'clean' });
    expect(report.resumed).toEqual([]);
    expect(announced(quitOk)).toEqual([true, false]);
    expect(announced(quitUnknown)).toEqual([false]);
  });

  it('adv-m3 engine #15: a run a quit announced with autoResume: true is still resumed after a boot that died before recovery', () => {
    const quit = r.runIn(dm, 'running', { bootId: '1' });
    h.core.transitions.apply(quit, 'quit', 'system');
    expect(announced(quit)).toEqual([true]);
    // Boot 2 died before step 7 ran (no clean shutdown); boot 3 recovers.
    const report = r.boot.recover({ ...BOOT, bootId: '3', previousShutdown: 'running' });
    expect(report.resumed).toEqual([quit]);
  });

  it('with runs.autoResume off a quit announces autoResume: false', () => {
    const quit = r.runIn(dm, 'running', { bootId: '1' });
    h.setAutoResume('off');
    h.core.transitions.apply(quit, 'quit', 'system');
    expect(announced(quit)).toEqual([false]);
  });
});

it.each([false, true])(
  'L15 AC 16: an expired MCP question cannot strand a native wait after clean shutdown, resumed=%s',
  (resumed) => {
    const runId = r.runIn(dm, 'waiting_input');
    r.setAutoResume('off');
    const serverId = h.ids.next('mcp');
    h.db.conn
      .prepare(
        `insert into mcp_servers(id,name,transport,url,config_hash,created_at,updated_at)
    values (?,'widget','http','https://widget.test',printf('%064x',0),0,0)`,
      )
      .run(serverId);
    const id = h.ids.next('eli');
    h.db.conn
      .prepare(
        `insert into mcp_elicitations(id,server_id,session_id,run_id,mode,schema_json,state,created_at,answered_at)
    select ?,?,session_id,id,'form','{}','expired',0,1 from runs where id=?`,
      )
      .run(id, serverId, runId);
    h.db.write((tx) =>
      h.ctx.log.append(tx, String(h.run(runId)['session_id']), {
        type: 'input.requested',
        runId,
        principal: 'system',
        payload: { requestId: id, kind: 'elicitation' },
      }),
    );
    if (resumed) {
      h.core.transitions.apply(runId, 'pause', 'system');
      h.core.transitions.apply(runId, 'resume', 'system', { requestOpen: true });
      expect(h.status(runId)).toBe('waiting_input');
    }
    const result = r.boot.recover({ ...BOOT, previousShutdown: 'clean' });
    expect(result.interrupted).toEqual([runId]);
    expect(h.status(runId)).toBe('interrupted');
  },
);
