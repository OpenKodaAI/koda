import { forgeBlock, workBlock, type ToolSessionLog } from '../../tools';
import type { EngineCtx } from '../runs/context';
import { postServiceCard } from './service-cards';

/**
 * Puts the cards of a finished tool call into the open reply of its run (L08 §5.5). The stored call
 * decides which cards it may post: a tool of an MCP server cannot show a task or a pull request.
 */
export function toolCards(
  ctx: EngineCtx,
  messageOf: (runId: string) => string | null,
): NonNullable<ToolSessionLog['recordBlocks']> {
  const producing = ctx.db.conn.prepare(`select 1 from steps s
    join messages m on m.id=s.message_id and m.run_id=s.run_id and m.session_id=s.session_id
    join runs r on r.id=s.run_id and r.session_id=s.session_id and r.agent_id=m.author_agent_id
    join sessions c on c.id=r.session_id and c.status='active'
    where s.id=? and s.run_id=? and s.session_id=? and m.id=? and m.author_agent_id=?
      and s.kind='tool' and s.status='done' and r.status='running'
      and m.status='streaming' and m.branch='current'`);
  const forge = ctx.db.conn.prepare<
    [string, string, string, string],
    { tool_name: string; repo_id: string }
  >(`select t.tool_name,w.repo_id from tool_calls t
  join tool_definitions d on d.name=t.tool_name and d.origin='native' and d.group_key='forge'
  join sessions s on s.id=t.session_id
  join conversations c on c.id=s.conversation_id and (c.active_session_id=s.id or c.active_session_id is null) and c.kind='session' and c.deleted_at is null
  join worktrees w on w.id=c.worktree_id and w.state='ready'
  where t.step_id=? and t.run_id=? and t.session_id=? and t.agent_id=?
   and t.integration_account_id is not null and t.status='done' and t.executor='koda' and t.decision in ('allow','ask')`);
  const work = ctx.db.conn
    .prepare<[string, string, string, string], string>(
      `select t.tool_name from tool_calls t
  join tool_definitions d on d.name=t.tool_name and d.origin='native' and d.group_key in ('tasks','delegation')
  where t.step_id=? and t.run_id=? and t.session_id=? and t.agent_id=?
   and t.status='done' and t.executor='koda' and t.decision in ('allow','ask')`,
    )
    .pluck();
  const service = ctx.db.conn
    .prepare<[string, string, string, string, string], string>(
      `select t.integration_account_id from tool_calls t
  join tool_definitions d on d.name=t.tool_name and d.origin='integration' and d.origin_ref=?
  where t.step_id=? and t.run_id=? and t.session_id=? and t.agent_id=?
   and t.status='done' and t.decision in ('allow','ask')`,
    )
    .pluck();
  return (tx, call, blocks) => {
    const { stepId, runId, sessionId, agentId } = call;
    const id = messageOf(runId);
    if (!id || !producing.get(stepId, runId, sessionId, id, agentId)) return;
    const origin = forge.get(stepId, runId, sessionId, agentId);
    const tool = work.get(stepId, runId, sessionId, agentId);
    for (const block of blocks) {
      if (origin) {
        const card = forgeBlock(origin.tool_name, origin.repo_id, block);
        if (card) ctx.appendIn(tx, id, card, stepId);
        continue;
      }
      if (tool) {
        const card = workBlock(tool, block);
        if (card) ctx.appendIn(tx, id, card, stepId);
        continue;
      }
      if (block.type === 'service') {
        const account = service.get(block.integrationId, stepId, runId, sessionId, agentId);
        if (account && account === block.accountId && block.toolCallId === stepId)
          postServiceCard(ctx, tx, id, block, stepId);
        continue;
      }
      if (
        (block.type === 'mcp-app' && block.toolCallId === stepId) ||
        (block.type === 'text' && block.markdown === 'mcp.app_available_off')
      ) {
        ctx.appendIn(tx, id, block, stepId);
      }
    }
  };
}
