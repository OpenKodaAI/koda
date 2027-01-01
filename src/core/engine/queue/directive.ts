import { MemoryTextSchema } from '@koda/contracts/entities/memory';
import type { EngineCtx } from '../runs/context';
import { SkillSlugSchema } from '@koda/contracts/entities/skills';
import { KodaError } from '../../kernel';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';

/** Only the user's own triggering text can give a run a directive (L07 §5.10). */
export function directive(text: string, principal: Principal) {
  if (principal !== 'local-desktop' && !principal.startsWith('device:')) return;
  const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  const argument = match?.[2]?.trim();
  const name = match?.[1];
  if (!name) return;
  if (name === 'plan') return argument ? { kind: 'plan' as const } : undefined;
  if (name === 'remember') {
    if (!argument || !MemoryTextSchema.shape.content.safeParse(argument).success)
      throw new KodaError('memory.invalid');
    return { kind: 'remember' as const, argument };
  }
  if (SkillSlugSchema.safeParse(name).success) return { kind: 'skill' as const, name };
}

export function resolveDirective(
  ctx: EngineCtx,
  cmd: ReturnType<typeof directive>,
  agentId: string,
) {
  if (!cmd || cmd.kind === 'plan') return cmd;
  if (cmd.kind === 'remember') return { kind: 'remember' as const };
  const skill = ctx.invocable?.(agentId, cmd.name);
  if (skill) return { kind: 'skill' as const, id: skill.id, version: skill.version };
}

export function inputDirective(db: Pick<WriteTx, 'conn'>, sessionId: string, messageId: string) {
  const row = db.conn
    .prepare(
      `select m.text,e.principal from messages m join session_events e
         on e.session_id=m.session_id and e.seq=m.first_seq and e.message_id=m.id
        where m.id=? and m.session_id=? and m.author_kind='user' and m.branch='current'
          and m.status='complete' and e.type='message.created' and json_extract(e.payload,'$.deliveredBy') is null
          and json_extract(e.payload,'$.imported') is null`,
    )
    .get(messageId, sessionId) as { text: string; principal: Principal } | undefined;
  return row && directive(row.text, row.principal);
}
