import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedRole } from '../../model-policy';
import type { NativeRuntime } from '../../runtimes';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { titlesOf } from './runner-title';

/** The conversation title call (L04 §5.8 `title`, L21 §5.1 attribution; adv-m3 renderer #18). */

let t: MigratedTestDb | undefined;
afterEach(() => t?.close());

function fixture(roleCalls?: Parameters<typeof titlesOf>[1]['roleCalls']) {
  t = migratedTestDb();
  const agentId = 'agt_00000000000000000000000001';
  const conversationId = 'cnv_00000000000000000000000001';
  const runId = 'run_00000000000000000000000002';
  const rootRunId = 'run_00000000000000000000000001';
  const conn = t.db.conn;
  conn.pragma('foreign_keys = OFF');
  conn
    .prepare(
      `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
           output_dir, sort_key, created_at, updated_at)
         values (?, 'Rune', 'rune', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
    )
    .run(agentId);
  conn
    .prepare(
      `insert into conversations (id, kind, title, title_source, lead_agent_id, created_at,
           updated_at) values (?, 'channel', 'Rune', 'derived', ?, 0, 0)`,
    )
    .run(conversationId, agentId);
  conn
    .prepare(
      `insert into messages (id, conversation_id, session_id, ord, author_kind, status, blocks,
           text, first_seq, last_seq, created_at, updated_at)
         values ('msg_1', ?, 'ses_1', 1, 'user', 'complete', '[]', 'Plan the launch', 1, 1, 0, 0)`,
    )
    .run(conversationId);
  conn
    .prepare(
      `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
           initiating_principal, queue_ord, runtime, model_id, provider_connection_id, effort,
           permission_mode, root_run_id, input_message_id, queued_at, updated_at)
         values (?, 'ses_1', ?, ?, 'completed', 'user', 'local-desktop', 1, 'native', 'prv_1:m',
           'prv_1', 'medium', 'ask', ?, 'msg_1', 0, 0)`,
    )
    .run(runId, conversationId, agentId, rootRunId);
  const calls: Parameters<NativeRuntime['oneShot']>[0][] = [];
  const setInput = (value: string) =>
    conn.prepare("UPDATE messages SET text=? WHERE id='msg_1'").run(value);
  const read = () =>
    conn.prepare('SELECT title FROM conversations WHERE id=?').pluck().get(conversationId);
  const state = {
    kill: false,
    output: 'Launch plan',
    callable: true,
    role: { runtime: 'native', modelId: 'prv_1:small' } as ResolvedRole,
  };
  const titles = titlesOf(t, {
    ...(roleCalls ? { roleCalls } : {}),
    runtime: {
      oneShot: (input) => {
        calls.push(input);
        return Promise.resolve({ text: state.output, usage: null });
      },
    },
    policy: {
      resolveRole: () => (state.callable ? state.role : null),
    },
    killSwitch: { isEngaged: () => state.kill },
  });

  return { titles, runId, rootRunId, conversationId, agentId, calls, read, setInput, state, conn };
}

describe('title role call', () => {
  it('L05 AC 33: passes P and the exact resolution to the role call and never retries via native', async () => {
    const oneShot = vi.fn(async () => ({ text: 'CLI title', usage: null }));
    const { titles, state, calls, read, runId, conn } = fixture(() => ({ oneShot }));
    state.role = {
      modelId: 'prv_1:small',
      runtime: 'codex',
      cli: {
        credentialId: 'cli',
        installation: 'codex',
        revision: 'A',
      },
    };
    await titles.afterFirstReply(runId);
    expect(read()).toBe('CLI title');
    expect(oneShot).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: 'title',
        prompt: 'Plan the launch',
        modelId: state.role.modelId,
      }),
      { forModelId: 'prv_1:m', role: state.role },
    );
    conn.prepare("UPDATE conversations SET title_source='derived'").run();
    oneShot.mockRejectedValueOnce(new Error('timeout'));
    await titles.afterFirstReply(runId);
    expect(read()).toBe('Plan the launch');
    expect(calls).toHaveLength(0);
  });
  it('is attributed to the conversation, the agent, the run and its root (agent-day and run spend)', async () => {
    const { titles, runId, rootRunId, conversationId, agentId, calls } = fixture();
    await titles.afterFirstReply(runId);
    expect(calls[0]?.attribution).toEqual({
      conversationId,
      runId,
      rootRunId,
      agentId,
      sessionId: 'ses_1',
    });
  });

  it('L21 §5.1, R4672: counts in the task, the automation and the project of its run', async () => {
    const { titles, runId, conversationId, calls, conn } = fixture();
    conn
      .prepare(
        `insert into automation_runs (id, automation_id, cause, status, created_at)
         values ('arn_1', 'aut_1', 'manual', 'running', 0)`,
      )
      .run();
    conn
      .prepare("update runs set task_id = 'tsk_1', automation_run_id = 'arn_1' where id = ?")
      .run(runId);
    conn
      .prepare(
        `insert into worktrees (id, repo_id, name, path, branch, base_branch, created_at, updated_at)
         values ('wtr_1', 'rep_1', 'topic', '/w', 'topic', 'main', 0, 0)`,
      )
      .run();
    conn.prepare("update conversations set worktree_id = 'wtr_1' where id = ?").run(conversationId);
    await titles.afterFirstReply(runId);
    expect(calls[0]?.attribution).toMatchObject({
      sessionId: 'ses_1',
      taskId: 'tsk_1',
      automationId: 'aut_1',
      automationRunId: 'arn_1',
      projectId: 'rep_1',
    });
  });

  it.each([false, true])(
    'L04 §5.8 and L06 §5.10: stop at a complete word, callable=%s',
    async (callable) => {
      const first = 'a'.repeat(54);
      const second = 'b'.repeat(8);
      const { state, titles, runId, read, setInput } = fixture();
      state.callable = callable;
      state.output = first + ' ' + second;
      setInput(first + ' \n ' + second);
      await titles.afterFirstReply(runId);
      expect(read()).toBe(first);
    },
  );
  it('never splits a surrogate pair or leaves a one-word title empty', async () => {
    const { state, titles, runId, read, setInput } = fixture();
    state.callable = false;
    setInput('𐐷'.repeat(65));
    await titles.afterFirstReply(runId);
    expect(read()).toBe('𐐷'.repeat(60));
  });
  it('uses the first current user message after the kill switch releases and issues a single call for overlapping replies', async () => {
    const { state, conn, calls, titles, runId, read, conversationId, agentId } = fixture();
    state.kill = true;
    await titles.afterFirstReply(runId);
    expect(calls).toHaveLength(0);
    state.kill = false;
    conn
      .prepare(
        `INSERT INTO messages(id,conversation_id,session_id,ord,author_kind,status,blocks,text,first_seq,last_seq,created_at,updated_at)
      VALUES('msg_2',?,'ses_1',2,'user','complete','[]','Later instructions',2,2,1,1)`,
      )
      .run(conversationId);
    conn
      .prepare(
        `INSERT INTO runs(id,session_id,conversation_id,agent_id,status,trigger,initiating_principal,queue_ord,runtime,model_id,provider_connection_id,effort,permission_mode,root_run_id,input_message_id,queued_at,updated_at)
      VALUES('run_b','ses_1',?,?,'completed','user','local-desktop',2,'native','prv_1:m','prv_1','medium','ask','run_b','msg_2',1,1)`,
      )
      .run(conversationId, agentId);
    await Promise.all([titles.afterFirstReply('run_b'), titles.afterFirstReply('run_b')]);
    expect(calls.map((c) => c.prompt)).toEqual(['Plan the launch']);
    expect(read()).toBe('Launch plan');
  });
  it('leaves a manual rename made while the title request was pending untouched', async () => {
    const { conn, titles, runId, read } = fixture();
    const pending = titles.afterFirstReply(runId);
    conn.prepare("UPDATE conversations SET title='My title',title_source='user'").run();
    await pending;
    expect(read()).toBe('My title');
  });
});
