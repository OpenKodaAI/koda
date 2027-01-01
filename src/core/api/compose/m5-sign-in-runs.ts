import * as z from 'zod';
import type { WriteTx } from '../../db';
import type { McpSignInDeps } from './m5-sign-in';
import type { Kernel } from './types';
import { required } from './m5-sign-in-peer';

interface Request {
  runId: string;
  sessionId: string;
  requestId: string;
}
const orphan = z.strictObject({ runId: z.string(), sessionId: z.string(), requestId: z.string() });
export function signInRuns(k: Kernel, deps: McpSignInDeps) {
  const { runner, engineRuns: engine, inbox } = deps;
  const limits = deps.m3.safety.limits.loop;
  const status = k.db.conn.prepare('select status from runs where id=? and session_id=?').pluck();
  function state(i: Request) {
    return status.get(i.runId, i.sessionId);
  }
  const active = k.db.conn.prepare(`select r.agent_id as agentId,r.conversation_id as conversationId
    from runs r join sessions s on s.id=r.session_id and s.conversation_id=r.conversation_id
    join conversations c on c.id=r.conversation_id
    join messages m on m.run_id=r.id and m.session_id=s.id and m.author_agent_id=r.agent_id
    join agents a on a.id=r.agent_id and a.state='active'
    where r.id=? and s.id=? and m.id=? and r.runtime='native' and r.host_id is null
    and r.status='running' and s.status='active' and c.status='active' and c.deleted_at is null
    and m.status='streaming' and m.branch='current'`);
  const waiting = k.db.conn
    .prepare(
      "select seq from events where name='run.waiting' and entity_id=? order by seq desc limit 1",
    )
    .pluck();
  function open(
    i: Request,
    href: string,
    titleKey: 'mcp.auth_required' | 'integrations.account_expired' = 'mcp.auth_required',
  ) {
    const { runId, sessionId, requestId } = i;
    const messageId = runner.driver.messageOf(runId);
    k.db.write((tx) => {
      const owner = z
        .strictObject({ agentId: z.string(), conversationId: z.string() })
        .safeParse(active.get(runId, sessionId, messageId ?? null)).data;
      if (!messageId || !owner) throw required();
      engine.transitions.apply(runId, 'input_requested', 'system', {}, tx);
      const eventSeq = waiting.get(runId);
      if (typeof eventSeq !== 'number' || state(i) !== 'waiting_input') throw required();
      engine.log.append(tx, sessionId, {
        type: 'input.requested',
        principal: 'system',
        runId,
        payload: { requestId, kind: 'sign_in' },
      });
      inbox.add(
        {
          ...owner,
          kind: 'decision',
          titleKey,
          href,
          runId,
          messageId,
          eventSeq,
          needsYouKey: 'run:' + runId,
          coalesceKey: 'input:' + runId + ':' + requestId,
        },
        tx,
      );
      tx.afterCommit(() => limits.leaveRunning(runId));
    });
  }
  function finish(tx: WriteTx, i: Request, result: 'answered' | 'expired' | 'restart') {
    const { runId, sessionId, requestId } = i;
    const before = state(i);
    if (!before) return;
    const answered = result === 'answered';
    engine.log.append(tx, sessionId, {
      type: answered ? 'input.answered' : 'input.expired',
      principal: answered ? 'local-desktop' : 'system',
      runId,
      payload: { requestId, kind: 'sign_in' },
    });
    inbox.resolve({ formsOfRun: runId }, answered ? 'answered' : 'expired', tx);
    if (before !== 'waiting_input' && before !== 'paused') return;
    if (result === 'restart' && before === 'waiting_input') {
      engine.transitions.apply(
        runId,
        'boot_found',
        'system',
        { requestOpen: false, autoResume: false },
        tx,
      );
      return;
    }
    engine.transitions.apply(
      runId,
      !answered && before === 'waiting_input' ? 'input_expired' : 'answered',
      'system',
      {},
      tx,
    );
    tx.afterCommit(() => {
      if (state(i) === 'running') limits.enterRunning(runId);
    });
  }
  function recover() {
    const pending = k.db.conn
      .prepare(
        `select e.run_id as runId,e.session_id as sessionId,
      json_extract(e.payload,'$.requestId') as requestId from session_events e
      where e.type='input.requested' and json_extract(e.payload,'$.kind')='sign_in'
      and not exists (select 1 from session_events a where a.session_id=e.session_id and a.seq>e.seq
      and a.type in ('input.expired','input.answered') and json_extract(a.payload,'$.requestId')=json_extract(e.payload,'$.requestId'))`,
      )
      .all();
    for (const i of orphan.array().parse(pending)) k.db.write((tx) => finish(tx, i, 'restart'));
  }
  return { open, finish, recover, state };
}
