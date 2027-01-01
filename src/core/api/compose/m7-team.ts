import type { EffortLevel, PermissionMode } from '@koda/contracts/entities/common';
import type { CreationForm } from '@koda/contracts/entities/agent';
import type { Agents, CallContext } from '../../agents';
import type { EngineRuns } from '../../engine';
import type { GuardrailsPolicy } from '../../guardrails';
import { KodaError } from '../../kernel';
import type { ToolsModule } from '../../tools';
import { teamTools, type TeamChannel } from '../../work/team';
import type { Kernel } from './types';

/** The tools with which an agent makes agents and channels (L19 §3.5), over their real owners. */

interface RunRow {
  root_run_id: string;
  agent_id: string;
  unattended: number;
  instruction_source: string;
  model_id: string;
  effort: EffortLevel;
}

const WRITES = `select count(*) from tool_calls c join runs r on r.id = c.run_id
  where r.root_run_id = @root and c.step_id <> @step
    and c.tool_name in ('agent_create', 'channel_create', 'channel_invite')
    and (c.status in ('done', 'unknown')
      or (c.status = 'running'
        and c.rowid < (select rowid from tool_calls where step_id = @step)))`;

export function registerTeamTools(
  k: Kernel,
  deps: {
    agents: Agents;
    members: EngineRuns['channels']['members'];
    policy: GuardrailsPolicy;
    tools: ToolsModule;
  },
): void {
  // The agents and the channels live on the computer of the person. A host has copies of some.
  if (k.config.hostNamespace !== undefined) return;
  const { conn } = k.db;
  const { service, directory } = deps.agents;
  const run = conn.prepare<[string], RunRow>(
    `select root_run_id, agent_id, unattended, instruction_source, model_id, effort
       from runs where id = ?`,
  );
  const writes = conn.prepare(WRITES).pluck();
  const channels = conn.prepare<[string], { id: string; title: string; lead: string | null }>(
    `select c.id, c.title, c.lead_agent_id as lead from conversations c
       join conversation_members m on m.conversation_id = c.id and m.agent_id = ?
      where c.kind = 'channel' and c.deleted_at is null order by c.updated_at desc limit 100`,
  );
  const members = conn
    .prepare<[string], string>(
      'select agent_id from conversation_members where conversation_id = ? order by position',
    )
    .pluck();
  const description = conn.prepare('select description from agents where id = ?').pluck();
  const by = (agentId: string): CallContext['principal'] => `agent:${agentId}` as never;

  deps.tools.registerWork(
    teamTools({
      runs: {
        facts(runId) {
          const row = run.get(runId);
          if (!row) return undefined;
          return {
            rootRunId: row.root_run_id,
            agentId: row.agent_id,
            mode: deps.policy.guardrails.effectiveMode(runId) as PermissionMode,
            attended: row.unattended === 0 && row.instruction_source === 'owner',
            brain: {
              // A qualified id names its connection (L04 §2.3).
              providerId: row.model_id.slice(0, row.model_id.indexOf(':')),
              modelId: row.model_id as CreationForm['modelId'],
              effort: row.effort,
            },
          };
        },
        writes: (root, step) => writes.get({ root, step }) as number,
      },
      agents: {
        list: () =>
          directory.list().map((agent) => ({
            id: agent.id,
            name: agent.name,
            role: agent.role,
            description: (description.get(agent.id) as string | undefined) ?? '',
            paused: agent.state === 'paused',
            hue: agent.mascot.hue,
          })),
        async check(form) {
          const { errors } = await service.validate({ step: 'all', form });
          const fields = Object.keys(errors);
          if (fields.length === 0) return;
          if (fields.length === 1 && errors.name === 'nameTaken')
            throw new KodaError('agent.name_taken');
          throw new KodaError('agent.invalid', { params: errors });
        },
        async create(form, maker, modeCap) {
          const { value } = await service.create(
            { form },
            { principal: by(maker), clientId: 'core', modeCap },
          );
          return value.id;
        },
      },
      channels: {
        of: (agentId): TeamChannel[] =>
          channels.all(agentId).map(({ id, title, lead }) => ({
            id,
            title,
            leadAgentId: lead,
            agentIds: members.all(id),
          })),
        create: (input, maker) => deps.members.create(input, by(maker)).value.id,
        invite(input, maker) {
          deps.members.addAll(input, by(maker));
        },
      },
    }),
  );
}
