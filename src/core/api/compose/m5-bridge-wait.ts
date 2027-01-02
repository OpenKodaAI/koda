import { isId } from '@koda/contracts/ids';
import {
  MessageBlockSchema,
  type MessageBlockEntity,
} from '@koda/contracts/entities/message-blocks';
import { publishEvent } from '../../db';
import { KodaError, toIso } from '../../kernel';
import type { McpFrameDeps } from '../../mcp';
import type { EngineRuns } from '../../engine';
import type { M3Area } from './m3';
import type { RunnerArea } from './runner';
import type { Kernel } from './types';

type Input = Parameters<McpFrameDeps['wait']>[0];

export interface FrameWaitDeps {
  m3: M3Area;
  runner: RunnerArea;
  engineRuns: EngineRuns;
}

function closeQuestion(
  block: Extract<MessageBlockEntity, { type: 'decision' | 'form' }>,
  now: number,
  closedReason: 'expired' | 'cancelled',
) {
  const deadline = block.expiresAt ? Math.min(now, Date.parse(block.expiresAt)) : now;
  return { ...block, expiresAt: toIso(deadline), closedReason };
}

export function createFrameWait(k: Kernel, deps: FrameWaitDeps, closing: AbortSignal) {
  const { engineRuns: engine } = deps;
  const limits = deps.m3.safety.limits.loop;
  const state = k.db.conn
    .prepare(
      'select state from mcp_elicitations where id=? and server_id=? and run_id=? and session_id=?',
    )
    .pluck();
  const active = k.db.conn
    .prepare(
      `select r.status from runs r join conversations c
    on c.id=r.conversation_id and c.lead_agent_id=r.agent_id
    where r.id=? and r.session_id=? and r.host_id is null`,
    )
    .pluck();
  const external = k.db.conn.prepare("select runtime!='native' from runs where id=?").pluck();
  /** Several calls of one CLI turn can wait at once, each for an answer of its own (R5859). */
  const waits = (i: Input) => {
    const now = status(i);
    return (
      now === 'waiting_input' ||
      now === 'paused' ||
      (now === 'waiting_approval' && external.get(i.runId) === 1)
    );
  };
  const remaining = k.db.conn.prepare(
    "select 1 from mcp_elicitations where run_id=? and state='pending' limit 1",
  );
  const get = (i: Input) => state.get(i.id, i.serverId, i.runId, i.sessionId);
  const status = (i: Input) => active.get(i.runId, i.sessionId);

  // Shutdown can expire the audit row before the transcript is updated. Leave the
  // run transition and input log to boot recovery so it still sees the lost wait.
  const recoverWaits: NonNullable<McpFrameDeps['recoverWaits']> = (tx, now) => {
    const rows = tx.conn
      .prepare<[], { msg: string; idx: number; raw: string }>(
        `
      select m.id msg, b.key idx, b.value raw from mcp_elicitations i
      join runs r on r.id=i.run_id and r.session_id=i.session_id
      join messages m on m.run_id=r.id and m.session_id=r.session_id
        and m.author_agent_id=r.agent_id and m.conversation_id=r.conversation_id
      join conversations c on c.id=m.conversation_id, json_each(m.blocks) b
      where (i.state='pending' or (i.state='expired' and r.status in ('waiting_input','paused','interrupted')))
        and c.deleted_at is null and m.branch='current' and m.status not in ('deleted','superseded')
        and b.value->>'id'=i.id and b.value->>'type'=case i.mode when 'url' then 'decision' else 'form' end
        and b.value->>'closedReason' is null and b.value->>'resolvedOptionId' is null
        and coalesce(b.value->>'submitted',0)=0`,
      )
      .all();
    for (const row of rows) {
      const block = MessageBlockSchema.safeParse(JSON.parse(row.raw)).data;
      if (block?.type !== 'form' && block?.type !== 'decision') continue;
      if (!isId('eli', block.id)) continue;
      engine.writer.updateIn(
        tx,
        row.msg,
        row.idx,
        closeQuestion(block, now, 'expired'),
        'mcp.respondElicitation',
      );
    }
  };

  function publish(i: Input) {
    const { runId, sessionId, serverId, id } = i;
    const msg = deps.runner.driver.messageOf(runId);
    const parsed = MessageBlockSchema.safeParse(i.block);
    const block = parsed.data;
    if (
      !msg ||
      !isId('mcp', serverId) ||
      (block?.type !== 'decision' && block?.type !== 'form') ||
      block.id !== id ||
      get(i) !== 'pending' ||
      i.signal.aborted ||
      closing.aborted
    )
      throw new KodaError('mcp.elicitation_expired');
    const index = k.db.write((tx) => {
      const owner = tx.conn
        .prepare(
          `select 1 from runs r join sessions s on s.id=r.session_id
        join conversations c on c.id=s.conversation_id and c.lead_agent_id=r.agent_id
        join messages m on m.run_id=r.id and m.author_agent_id=r.agent_id and m.session_id=s.id
        join agents a on a.id=r.agent_id and a.state='active'
        where r.id=? and s.id=? and m.id=? and c.status='active' and c.deleted_at is null
          and s.status='active' and m.status='streaming' and m.branch='current'`,
        )
        .get(runId, sessionId, msg);
      if (!owner) throw new KodaError('mcp.elicitation_expired');
      if (status(i) === 'running') {
        engine.transitions.apply(runId, 'input_requested', 'system', {}, tx);
        tx.afterCommit(() => limits.leaveRunning(runId));
      } else if (!waits(i) || status(i) === 'paused')
        throw new KodaError('mcp.elicitation_expired');
      engine.log.append(tx, sessionId, {
        type: 'input.requested',
        principal: 'system',
        runId,
        payload: { requestId: id, kind: 'elicitation' },
      });
      publishEvent(k, tx, 'mcp.elicitation_requested', 'system', { serverId });
      return engine.writer.appendIn(tx, msg, block);
    });
    return { block, msg, index };
  }

  const writable = k.db.conn
    .prepare(`select 1 from messages m join conversations c on c.id=m.conversation_id
    where m.id=? and m.run_id=? and m.session_id=? and m.branch='current'
      and m.status not in ('deleted','superseded') and c.deleted_at is null
      and json_extract(m.blocks,?)=?`);
  function release(i: Input, { msg, index, block }: ReturnType<typeof publish>) {
    if (closing.aborted || !k.db.conn.open) return;
    const { id, runId, sessionId } = i;
    const result = get(i);
    const expired = result === 'expired' || !result;
    const closedReason = expired ? 'expired' : result === 'cancelled' ? 'cancelled' : undefined;
    if (!status(i)) return;
    k.db.write((tx) => {
      engine.log.append(tx, sessionId, {
        type: expired ? 'input.expired' : 'input.answered',
        principal: 'system',
        runId,
        payload: { requestId: id, kind: 'elicitation' },
      });
      if (writable.get(msg, runId, sessionId, '$[' + index + '].id', id)) {
        const updated = closedReason
          ? closeQuestion(block, k.clock.now(), closedReason)
          : block.type === 'form'
            ? { ...block, submitted: true }
            : { ...block, resolvedOptionId: result === 'accepted' ? 'accept' : 'decline' };
        engine.writer.updateIn(tx, msg, index, updated, 'mcp.respondElicitation');
      }
      if (!remaining.get(runId)) {
        const before = status(i);
        if (waits(i)) {
          engine.transitions.apply(
            runId,
            expired && before === 'waiting_input' ? 'input_expired' : 'answered',
            'system',
            {},
            tx,
          );
        }
        tx.afterCommit(() => {
          if (status(i) === 'running') limits.enterRunning(runId);
        });
      }
    });
  }
  const wait: McpFrameDeps['wait'] = async (i) => {
    const published = publish(i);
    const check = () =>
      k.db.whenIdle(() => {
        if (!i.signal.aborted && !waits(i)) i.cancel();
      });
    const off = k.bus.on('feed.appended', check);
    const end = () => {
      off();
      closing.removeEventListener('abort', i.cancel);
      if (!closing.aborted) k.db.whenIdle(() => release(i, published));
    };
    if (i.signal.aborted) {
      end();
      return;
    }
    i.signal.addEventListener('abort', end, { once: true });
    closing.addEventListener('abort', i.cancel, { once: true });
    check();
  };
  return { wait, recoverWaits };
}
