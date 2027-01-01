import type * as z from 'zod';
import { agentNameKey, type CreationForm } from '@koda/contracts/entities/agent';
import { KodaError } from '../../kernel';
import { WORK_TOOL_LIMITS, type ToolCtx, type WorkToolInputs, type WorkTools } from '../../tools';
import { channelTitle, teamCards } from './card';
import { faceOf } from './mascot';
import type { TeamDeps, TeamRun } from './ports';

/**
 * Agents and channels that an agent makes because a person asked for them (L19 §3.5). Every write
 * waits for the yes of the person, in every mode: a new agent is an instruction that stays, and a
 * membership is the consent to be given work (L09 §5.6.2).
 */

type AgentInput = z.output<WorkToolInputs['agent_create']>['agents'][number];

const denied = (reason: string): KodaError =>
  new KodaError('guardrail.denied', { params: { reason } });

export function teamTools(
  deps: TeamDeps,
): Required<Pick<WorkTools, 'team_list' | 'agent_create' | 'channel_create' | 'channel_invite'>> {
  const { runs, agents, channels } = deps;
  const cards = teamCards(deps);

  function runOf(call: Pick<ToolCtx, 'runId'>): TeamRun {
    const run = runs.facts(call.runId);
    if (!run) throw new KodaError('tool.unavailable');
    if (!run.attended) throw denied('not_attended');
    return run;
  }
  function writerOf(call: ToolCtx): TeamRun {
    call.signal.throwIfAborted();
    const run = runOf(call);
    if (runs.writes(run.rootRunId, call.stepId) >= WORK_TOOL_LIMITS.teamWritesPerRun)
      throw denied('team_limit');
    return run;
  }
  const available = ({ runId }: { runId?: string }) =>
    runId !== undefined && runs.facts(runId)?.attended === true;

  function formOf(input: AgentInput, run: TeamRun, hues: ReadonlySet<string>): CreationForm {
    return {
      ...run.brain,
      templateId: null,
      name: input.name,
      role: input.role,
      description: input.description ?? '',
      mascot: faceOf(input.name, hues),
      instructions: input.instructions,
      ...{ tools: [], skills: [], disabledSkills: [], knowledge: [] },
    };
  }

  return {
    team_list: {
      available,
      execute(_input, call) {
        const run = runOf(call);
        return Promise.resolve({
          output: {
            agents: agents.list().map(({ id, name, role, description, paused }) => ({
              agent_id: id,
              ...{ name, role, description, paused },
              ...(id === run.agentId ? { you: true } : {}),
            })),
            channels: channels.of(run.agentId).map((channel) => ({
              conversation_id: channel.id,
              title: channel.title,
              lead_agent_id: channel.leadAgentId,
              agent_ids: channel.agentIds,
            })),
          },
        });
      },
    },
    agent_create: {
      available,
      about: cards.agents,
      async execute({ agents: wanted }, call) {
        const run = writerOf(call);
        const names = new Set(wanted.map(({ name }) => agentNameKey(name)));
        if (names.size < wanted.length) throw new KodaError('agent.name_taken');
        const hues = new Set(agents.list().map(({ hue }) => hue));
        const forms = wanted.map((one) => {
          const form = formOf(one, run, hues);
          hues.add(form.mascot.hue);
          return form;
        });
        // All or none: a name that is taken is found before the first agent exists.
        for (const form of forms) await agents.check(form);
        const made: { agent_id: string; name: string }[] = [];
        for (const form of forms) {
          const id = await agents.create(form, run.agentId, run.mode);
          made.push({ agent_id: id, name: form.name });
        }
        return {
          output: { agents: made },
          blocks: [{ type: 'agents', agentIds: made.map(({ agent_id: id }) => id) }],
        };
      },
    },
    channel_create: {
      available,
      about: cards.channel,
      execute: async ({ title: wanted, agent_ids: ids, lead_agent_id: lead }, call) => {
        const run = writerOf(call);
        const title = channelTitle(wanted);
        // Who makes a channel is in it, so the answer of the person reaches somebody.
        const agentIds = [...new Set([run.agentId, ...ids])];
        const leadAgentId = lead ?? run.agentId;
        const id = channels.create({ title, agentIds, leadAgentId }, run.agentId);
        return {
          output: { conversation_id: id, title, lead_agent_id: leadAgentId, agent_ids: agentIds },
          blocks: [{ type: 'channel', conversationId: id }],
        };
      },
    },
    channel_invite: {
      available,
      about: cards.invite,
      execute: async ({ conversation_id: conversationId, agent_ids: agentIds }, call) => {
        const run = writerOf(call);
        if (!channels.of(run.agentId).some(({ id }) => id === conversationId))
          throw denied('not_member');
        channels.invite({ conversationId, agentIds }, run.agentId);
        return {
          output: { conversation_id: conversationId, agent_ids: agentIds },
          blocks: [{ type: 'channel', conversationId }],
        };
      },
    },
  };
}
