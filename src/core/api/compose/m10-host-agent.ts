import { join } from 'node:path';
import { agentNameKey } from '@koda/contracts/entities/agent';
import type { BundleModel, RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import { autoCompactToColumn } from '../../engine';
import type { Clock } from '../../kernel';
import { SNAPSHOT_MARK } from '../../secrets';
import { accountOf } from './m10-host-models';
import { writeSetting } from './m10-host-policy';

/** The agent and the conversation of a run, as rows of this Core (L24b §5.15). */

/** The folder that an agent gets on this computer. Two agents may have names that write alike. */
export const outputFolder = (home: string, { id, name }: { id: string; name: string }) =>
  join(
    ...[home, 'koda', 'agents'],
    `${
      name
        .normalize('NFKD')
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'agent'
    }-${id.slice(-6).toLowerCase()}`,
  );

export function writeAgent(
  { clock, home }: { clock: Clock; home: string },
  tx: WriteTx,
  bundle: Pick<RunBundleV1, 'agent' | 'guardrails' | 'memory' | 'home'>,
  primary: BundleModel,
): void {
  const now = clock.now();
  const { conn } = tx;
  const { agent, memory, home: asks } = bundle;
  const { permissions: p } = bundle.guardrails;
  // An agent that has noted nothing yet can still do it.
  const remembers = memory.length > 0 || asks.tools.includes('remember');
  const key = agentNameKey(agent.name);
  // The desktop may have given a name to another agent since the last run.
  conn.prepare('update agents set name_key = id where name_key = ? and id <> ?').run(key, agent.id);
  const row = {
    ...{ id: agent.id, name: agent.name, name_key: key, role: agent.role, updated_at: now },
    ...{ provider_id: primary.modelId.split(':')[0], model_id: primary.modelId },
    ...{ credential_id: accountOf(primary), effort: agent.effort ?? 'medium' },
    ...{ temperature: agent.temperature ?? null, compact_policy: agent.compactPolicy },
    ...{ max_output_tokens: agent.maxOutputTokens ?? null, instructions_version: 1 },
    ...{ memory_enabled: remembers ? 1 : 0, perm_mode: agent.permissionMode },
    ...{ perm_send: p.canSendMessages ? 1 : 0, perm_spend: p.canSpendMoney ? 1 : 0 },
    ...{ perm_delete: p.canDeleteFiles ? 1 : 0, perm_publish: p.canPublish ? 1 : 0 },
    ...{ perm_audience: p.audience, perm_mac: SNAPSHOT_MARK, browser_profile: p.browserProfile },
    ...{ external_memory: p.externalMemory, external_knowledge: p.externalKnowledge ? 1 : 0 },
    external_runtime_acks: JSON.stringify(p.externalRuntimeAcks),
    ...{ output_dir: outputFolder(home, agent), task_limit: agent.limits.taskLimit },
    max_steps_per_run: agent.limits.maxSteps,
    ...{ max_run_minutes: agent.limits.maxRunMinutes, state: 'active' },
  };
  const first = {
    // Nobody sees the agents of a host.
    ...{ mascot_seed: 'host', mascot_shape: 'circle', mascot_hue: 'fog' },
    ...{ sort_key: now, created_at: now },
  };
  const columns = Object.keys(row);
  const all = [...columns, ...Object.keys(first)];
  conn
    .prepare(
      `insert into agents (${all.join(', ')}) values (${all.map((c) => `@${c}`).join(', ')})
       on conflict (id) do update set ${columns.map((c) => `${c} = @${c}`).join(', ')}`,
    )
    .run({ ...row, ...first });
  conn
    .prepare(
      `insert into agent_instruction_versions (agent_id, version, text, author, created_at)
         values (?, 1, ?, 'user', ?)
       on conflict (agent_id, version) do update set text = excluded.text`,
    )
    .run(agent.id, agent.instructions, now);
  writeSetting(tx, now, 'agentLocale', agent.locale);
  writeSetting(tx, now, 'timezone', agent.timeZone);
  conn
    .prepare(
      `insert into profile (name, created_at, updated_at) values (?, ?, ?)
       on conflict (id) do update set name = excluded.name, updated_at = excluded.updated_at`,
    )
    .run(agent.userName || 'user', now, now);
}

export function writeConversation(
  { clock }: { clock: Clock },
  tx: WriteTx,
  { agent, session }: RunBundleV1,
  primary: BundleModel,
  worktreeId: string | null,
): void {
  const now = clock.now();
  const { conversationId: id } = session;
  const values = {
    ...{ id, agentId: agent.id, name: agent.name, now, worktreeId },
    ...{ modelId: primary.modelId, connectionId: primary.modelId.split(':')[0] },
    ...{ effort: agent.effort ?? null, mode: agent.permissionMode },
    compact: autoCompactToColumn(session.autoCompact),
  };
  // The desktop finds the title (R4889). A person never sees this one.
  tx.conn
    .prepare(
      `insert into conversations (id, kind, title, title_source, lead_agent_id, origin, model_id,
         provider_connection_id, effort, permission_mode, auto_compact, worktree_id, created_at,
         updated_at)
         values (@id, 'session', @name, 'user', @agentId, 'user', @modelId, @connectionId, @effort,
           @mode, @compact, @worktreeId, @now, @now)
       on conflict (id) do update set lead_agent_id = @agentId, model_id = @modelId,
         provider_connection_id = @connectionId, effort = @effort, permission_mode = @mode,
         auto_compact = @compact, worktree_id = @worktreeId, status = 'active', updated_at = @now`,
    )
    .run(values);
  tx.conn
    .prepare(
      `insert or ignore into conversation_members
         (conversation_id, agent_id, role, joined_at, joined_via, joined_by, position)
         values (?, ?, 'lead', ?, 'created', 'system', 0)`,
    )
    .run(id, agent.id, now);
}
