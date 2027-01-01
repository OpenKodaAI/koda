import type * as z from 'zod';
import type { ApprovalDetails } from '@koda/contracts/entities/approval';
import type { WorkToolInputs } from '../../tools';
import type { TeamDeps } from './ports';

/** What the person reads before they say yes (L19 §3.5): everything that the call would write. */

type Rows = ApprovalDetails['rows'];
type Input<N extends keyof WorkToolInputs> = z.output<WorkToolInputs[N]>;

/** As long as one row of a card. */
const ROW = 2_000;

/** As the dialog of the app writes one: lower case, one word, without the sign. */
export const channelTitle = (title: string): string =>
  title.trim().toLowerCase().replace(/^#+/, '').trim().replace(/\s+/g, '-');

const row = (labelKey: string, value: string) => ({ labelKey: `approval.team.${labelKey}`, value });

export function teamCards(deps: Pick<TeamDeps, 'agents' | 'channels'>) {
  /** An unknown id is shown as it is: the call is refused then, and never made for somebody else. */
  function names(ids: readonly string[]): string {
    const known = new Map(deps.agents.list().map(({ id, name }) => [id, name]));
    return ids.map((id) => known.get(id) ?? id).join(', ');
  }
  return {
    agents: ({ agents }: Input<'agent_create'>): Rows =>
      agents.flatMap(({ name, role, description, instructions }) => {
        const parts = Math.ceil(instructions.length / ROW);
        return [
          row('agent', `${name} · ${role}`),
          ...(description ? [row('about', description)] : []),
          ...Array.from({ length: parts }, (_, k) =>
            row('instructions', instructions.slice(k * ROW, (k + 1) * ROW)),
          ),
        ];
      }),
    channel: (input: Input<'channel_create'>, agentId: string | null): Rows => {
      const lead = input.lead_agent_id ?? agentId;
      return [
        row('channel', `#${channelTitle(input.title)}`),
        row('members', names([...new Set([...(agentId ? [agentId] : []), ...input.agent_ids])])),
        ...(lead ? [row('lead', names([lead]))] : []),
      ];
    },
    invite: (input: Input<'channel_invite'>, agentId: string | null): Rows => {
      const title = agentId
        ? deps.channels.of(agentId).find(({ id }) => id === input.conversation_id)?.title
        : undefined;
      return [
        row('invite', title === undefined ? input.conversation_id : `#${title}`),
        row('members', names(input.agent_ids)),
      ];
    },
  };
}
