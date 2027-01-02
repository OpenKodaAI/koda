import type { McpFrameDeps } from '../../mcp';
import { KodaError } from '../../kernel';
import { contentVisibility } from './content-access';
import type { M5BridgeDeps } from './m5-bridge';
import type { Kernel } from './types';

export function frameAccess(k: Kernel, deps: M5BridgeDeps, signal: AbortSignal) {
  const visibility = contentVisibility(k.db);
  const owner = k.db.conn
    .prepare(
      `select a.id from sessions s join conversations c on c.id=s.conversation_id
    join agents a on a.id=c.lead_agent_id
    where s.id=? and s.status='active' and c.status='active' and c.deleted_at is null
      and a.state='active' and s.host_id is null`,
    )
    .pluck();
  const bound = k.db.conn.prepare(`select 1 from runs
    where id=? and session_id=? and agent_id=? and host_id is null
      and (status in ('running','completed','waiting_input','paused')
        or (runtime!='native' and status='waiting_approval'))`);
  const current = k.db.conn.prepare(`select 1 from steps s
    join runs r on r.id=s.run_id and r.session_id=s.session_id
    join messages m on m.id=s.message_id and m.run_id=r.id and m.session_id=s.session_id
    join tool_calls t on t.step_id=s.id and t.run_id=r.id and t.session_id=s.session_id
    where s.id=? and r.id=? and r.session_id=? and r.agent_id=? and t.agent_id=r.agent_id
      and r.status in ('running','completed') and r.runtime='native' and r.host_id is null
      and t.status='done' and s.status='done' and m.author_agent_id=r.agent_id
      and m.status in ('streaming','complete') and m.branch='current'
      and exists(select 1 from json_each(m.blocks) b
      where json_extract(b.value,'$.type')='mcp-app' and json_extract(b.value,'$.toolCallId')=s.id
      and json_extract(b.value,'$.serverId')=? and json_extract(b.value,'$.frameBlobId')=?)`);
  const check: McpFrameDeps['check'] = (serverId, hash, sessionId, caller, runId) => {
    const agentId = owner.get(sessionId);
    if (
      signal.aborted ||
      caller.signal?.aborted ||
      typeof agentId !== 'string' ||
      !visibility.agent(caller.principal, agentId)
    )
      throw new KodaError('mcp.app_disabled');
    if (runId !== undefined && !bound.get(runId, sessionId, agentId))
      throw new KodaError('mcp.app_disabled');
    deps.checkServer(serverId, hash, agentId, sessionId, caller);
  };
  const checkFrame: NonNullable<McpFrameDeps['checkFrame']> = (i) => {
    if (
      signal.aborted ||
      owner.get(i.sessionId) !== i.agentId ||
      !current.get(i.toolCallId, i.runId, i.sessionId, i.agentId, i.serverId, i.frameBlobId)
    )
      throw new KodaError('mcp.app_disabled');
  };
  return { check, checkFrame };
}
