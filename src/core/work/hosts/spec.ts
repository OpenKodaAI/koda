import { createHash } from 'node:crypto';
import { KodaError } from '../../kernel';
import type { AutomationRow } from '../automations';
import type { EventResource } from '../intake';
import type { Notes } from './notes';
import type { HostWorkDeps } from './ports';
import { AutomationSpecV1Schema, type AutomationSpecV1 } from './schemas';

/** The automation as a host gets it (L18 §5.13.2), and the number that says which version it is. */

type Definition = Omit<AutomationSpecV1, 'v' | 'rev' | 'handoff' | 'intake'>;

/** The words of a webhook or an event can be the instruction, and those are somebody else's. */
export const audienceOf = (trigger: Definition['trigger']) => ({
  external: trigger.kind !== 'schedule' && trigger.payloadIsRequest === true,
});

export function createSpecs(deps: Pick<HostWorkDeps, 'automations' | 'agents'> & { notes: Notes }) {
  const { automations, agents, notes } = deps;

  function definition(row: AutomationRow, copyKnowledge: boolean): Definition {
    const agentId = row.agent_id;
    const trigger = automations.trigger(row);
    const audience = audienceOf(trigger);
    const argv = row.precheck_argv === null ? null : (JSON.parse(row.precheck_argv) as string[]);
    return {
      automationId: row.id as Definition['automationId'],
      agentId: agentId as Definition['agentId'],
      name: row.name,
      prompt: row.prompt,
      trigger,
      destination: {
        kind: row.owner_kind === 'agent' ? 'conversation' : row.destination_kind,
        label: row.destination_label,
        ...(row.destination_conversation_id === null
          ? {}
          : { conversationId: row.destination_conversation_id as `cnv_${string}` }),
      },
      ...(row.model_id === null ? {} : { modelId: row.model_id }),
      maxRunSeconds: row.max_run_seconds,
      maxRunsPerHour: row.max_runs_per_hour,
      skipIfUnchanged: row.skip_if_unchanged === 1,
      ...(argv === null
        ? {}
        : { precheck: { argv, ...(row.precheck_cwd ? { cwd: row.precheck_cwd } : {}) } }),
      authorKind: row.author_kind,
      ...(row.origin_mode_cap === null ? {} : { originModeCap: row.origin_mode_cap }),
      chainDepth: row.chain_depth,
      // An agent can write the prompt of a routine, and only a person's words name a target.
      delegateAgentIds:
        row.author_kind === 'user'
          ? (agents.mentioned(row.prompt).slice(0, 64) as Definition['delegateAgentIds'])
          : [],
      memorySnapshot:
        agentId === null
          ? []
          : (agents.memories(agentId, audience) as Definition['memorySnapshot']),
      ...(copyKnowledge && agentId !== null
        ? { knowledge: agents.knowledge(agentId, audience) as Definition['knowledge'] & {} }
        : {}),
      // The host gives its own token, and the secret of the sender stays the same.
      ...(row.trigger_kind === 'webhook'
        ? {
            webhook: {
              scheme: row.webhook_scheme,
              ...(row.webhook_secret_ref === null ? {} : { secretRef: row.webhook_secret_ref }),
            },
          }
        : {}),
    };
  }

  return {
    /** Equal for as long as nothing changes that the host has to be told. */
    digest(row: AutomationRow, copyKnowledge: boolean, watches: readonly EventResource[]): string {
      const agent = row.agent_id === null ? undefined : agents.get(row.agent_id);
      const parts = [
        definition(row, copyKnowledge),
        ...[row.handoff_after, agent?.version ?? null],
        // "All of them" is another set when a project is opened, and the host cannot see that.
        watches.map(({ source, accountId, resource }) => [source, accountId, resource]).sort(),
      ];
      return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
    },
    /** `AutomationSpecV1`, made when it is sent. */
    of(id: string): AutomationSpecV1 {
      const row = automations.read(id);
      const note = notes.get(id);
      if (!row || !note) throw new KodaError('automation.not_installed');
      const handoff = automations.handoff(row);
      const intake = notes.seed(id);
      return AutomationSpecV1Schema.parse({
        v: 1,
        rev: note.rev,
        ...definition(row, note.copyKnowledge),
        handoff: {
          text: [handoff?.summary, handoff?.notes].filter(Boolean).join('\n\n').slice(0, 200_000),
          tainted: handoff?.tainted ?? false,
          after: row.handoff_after,
        },
        ...(intake ? { intake } : {}),
      } satisfies AutomationSpecV1);
    },
  };
}

export type Specs = ReturnType<typeof createSpecs>;
