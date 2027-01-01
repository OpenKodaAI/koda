import type { DecisionFacts } from '../../guardrails';
import type { Db } from '../../db';
import type { ToolCtx } from '../registry/spec';

function protectedMemory(db: Db, id: unknown, agentId: string): boolean {
  return (
    typeof id === 'string' &&
    !!db.conn
      .prepare(
        "select 1 from memories where id=? and status='active' and (agent_id is null or (agent_id=? and (source<>'agent' or pinned=1)))",
      )
      .get(id, agentId)
  );
}

function globalSkill(db: Db, name: unknown): boolean {
  return (
    typeof name === 'string' &&
    !!db.conn
      .prepare("select 1 from skills where name=? and state='active' and agent_id is null")
      .get(name)
  );
}

function skillProtection(
  db: Db,
  name: string,
  args: Record<string, unknown>,
  external: boolean,
): DecisionFacts['protectedRecord'] {
  const global =
    name === 'create_skill' ? args.scope === 'global' : !external && globalSkill(db, args.name);
  return external || global ? { external, global, reason: 'protected_record' } : null;
}

export function protectedRecord(
  db: Db,
  name: string,
  args: Record<string, unknown>,
  ctx: ToolCtx,
): NonNullable<DecisionFacts['protectedRecord']> | null {
  const external =
    db.conn
      .prepare('select instruction_source from runs where id=? and agent_id=? and session_id=?')
      .pluck()
      .get(ctx.runId, ctx.agentId, ctx.sessionId) === 'external';
  const record = { external, global: false, reason: 'protected_record' as const };
  switch (name) {
    case 'remember':
      if (args.pin === true) return { ...record, reason: 'pin_request' };
      return external || args.scope === 'workspace' ? record : null;
    case 'forget_memory':
      return external || protectedMemory(db, args.memory_id, ctx.agentId) ? record : null;
    case 'create_skill':
    case 'revise_skill':
      return skillProtection(db, name, args, external) ?? null;
    default:
      return null;
  }
}
