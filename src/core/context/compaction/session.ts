import { KodaError } from '../../kernel';
import {
  compactionThreshold,
  bufferTokensFor,
  outputReserveOf,
  limitTokensOf,
} from '../tokens/thresholds';
import type { CompactionDeps } from './deps';
import type { AutoCompactSetting } from '../ports';
interface SessionRow {
  id: string;
  conversation_id: string;
  agent_id: string;
  model_id: string;
  max_output_tokens: number | null;
  setting: string;
  runtime: string | null;
  used_tokens: number | null;
  sync_state: string | null;
  seed: string;
  origin: string;
  last_seq: number;
}
export function active(d: CompactionDeps, id: string) {
  const row = d.db.conn
    .prepare('select active_session_id from conversations where id=? and deleted_at is null')
    .get(id) as { active_session_id: string | null } | undefined;
  if (!row) throw new KodaError('conversation.not_found');
  return row.active_session_id;
}
export function session(d: CompactionDeps, id: string, runId?: string) {
  const row = d.db.conn
    .prepare(
      `select s.id,s.last_seq,s.seed,s.sync_state,c.origin,s.conversation_id,coalesce(r.agent_id,c.lead_agent_id) agent_id,
 coalesce(r.model_id,c.model_id,a.model_id,x.model_id,(select model_id from runs where session_id=s.id order by queue_ord desc limit 1)) model_id,
 a.max_output_tokens,case when c.auto_compact='inherit' then coalesce(a.compact_policy,'auto') else c.auto_compact end setting,
 coalesce(r.runtime,(select runtime from runs where session_id=s.id order by queue_ord desc limit 1)) runtime,x.used_tokens
 from sessions s join conversations c on c.id=s.conversation_id
 left join runs r on r.id=? and r.session_id=s.id
 left join agents a on a.id=coalesce(r.agent_id,c.lead_agent_id)
 left join context_snapshots x on x.session_id=s.id where s.id=?`,
    )
    .get(runId ?? null, id) as SessionRow | undefined;
  if (!row) throw new KodaError('conversation.not_found');
  const setting: AutoCompactSetting =
    row.setting === 'off' || row.setting === 'auto' ? row.setting : Number(row.setting);
  // A new or cleared CLI session already has a model, before it has a recorded run.
  const runtime =
    row.runtime ??
    (row.model_id ? d.profiles.profileOf(row.model_id)?.runtime : undefined) ??
    'native';
  return { ...row, setting, runtime };
}
export type Session = ReturnType<typeof session>;
export function windowOf(d: CompactionDeps, s: Session, id = s.model_id) {
  const profile = d.profiles.profileOf(id);
  if (!profile) throw new KodaError('model.unavailable', { params: { modelId: id } });
  const input = { profile, agentMaxOutputTokens: s.max_output_tokens };
  const limit = limitTokensOf(input),
    buffer = bufferTokensFor(limit, outputReserveOf(input));
  const threshold = compactionThreshold(limit, buffer, s.setting) ?? limit;
  return {
    id,
    limit,
    buffer,
    threshold,
    efforts: profile.efforts,
    native: !!(d.native && (profile.nativeCompaction || profile.contextEditing)),
  };
}
export function hasTools(d: CompactionDeps, id: string) {
  return toolOwner(d, id) !== undefined;
}
export function owner(d: CompactionDeps, id: string) {
  return running(d, id) ?? toolOwner(d, id);
}
function toolOwner(d: CompactionDeps, id: string) {
  return d.db.conn
    .prepare(
      "select run_id from tool_calls where session_id=? and status in ('running','pending','awaiting_approval') limit 1",
    )
    .pluck()
    .get(id) as string | undefined;
}
export function running(d: CompactionDeps, id: string) {
  return d.db.conn
    .prepare("select id from runs where session_id=? and status='running' limit 1")
    .pluck()
    .get(id) as string | undefined;
}
