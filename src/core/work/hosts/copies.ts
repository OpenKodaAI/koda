import type { HostCopies } from '@koda/contracts/entities/automations';
import { KodaError } from '../../kernel';
import type { Moves } from './installs';
import type { HostWorkDeps } from './ports';
import { audienceOf } from './spec';

/**
 * What a host gets with an automation (L18 §5.13.6). It is read before the person says yes, so it
 * says what would go, and it sends nothing.
 */

const sizeOf = ({ title, content }: { title: string; content: string }) =>
  Buffer.byteLength(title) + Buffer.byteLength(content);

export function createCopies(
  deps: Pick<HostWorkDeps, 'automations' | 'agents' | 'intake' | 'seam'>,
  moves: Pick<Moves, 'refusal'>,
) {
  const { automations, agents } = deps;
  return async (id: string, hostId: string): Promise<HostCopies> => {
    const row = automations.read(id);
    if (!row) throw new KodaError('rpc.not_found');
    const refusal = await moves.refusal(row, hostId);
    const { agent_id: agentId } = row;
    const audience = audienceOf(automations.trigger(row));
    const notes = agentId === null ? [] : agents.memories(agentId, audience);
    const watched = row.trigger_kind === 'event' ? deps.intake.watchedBy(row.id) : [];
    return {
      ...(refusal === undefined ? {} : { refusal }),
      memory: {
        entries: notes.length,
        bytes: notes.reduce((bytes, note) => bytes + sizeOf(note), 0),
      },
      ...(agentId === null
        ? { knowledge: [], accounts: [], servers: [], models: [] }
        : {
            knowledge: agents.knowledgeOffers(agentId, audience) as HostCopies['knowledge'],
            accounts: agents.accounts(agentId, hostId, watched) as HostCopies['accounts'],
            servers: agents.servers(agentId, hostId),
            models: agents
              .fallbacks(agentId)
              .filter((modelId) => !deps.seam.reachesModel(hostId, { agentId, modelId }))
              .slice(0, 100) as HostCopies['models'],
          }),
    };
  };
}
