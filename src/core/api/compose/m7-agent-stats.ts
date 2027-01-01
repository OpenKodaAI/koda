import type { AgentStats } from '@koda/contracts/entities/agent';
import type { EngineRuns } from '../../engine';
import { resolveZone } from '../../usage';
import type { TaskBoard } from '../../work/board';
import type { AgentsFacade } from '../routes/agents';
import type { Kernel } from './types';

/** `agents.get` with the two figures that are not in the ledger (L10 §5.6.3). */

const DAY_MS = 86_400_000;
/** Today and the six days before it. */
const DAYS_BEFORE = 6;

type Get = NonNullable<AgentsFacade['get']>;

export function withAgentStats<T extends { get: Get }>(
  k: Pick<Kernel, 'settings' | 'clock'>,
  agents: T,
  sources: { board: Pick<TaskBoard, 'reads'>; runs: Pick<EngineRuns, 'writtenBy'> },
): T {
  function stats(agentId: string): AgentStats {
    const setting = k.settings.get('timezone');
    const zone = resolveZone(typeof setting === 'string' ? setting : 'auto', k.clock.zone());
    const format = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const now = k.clock.now();
    // Calendar days, so a day of 23 or 25 hours counts once.
    const noon = Date.parse(`${format.format(now)}T12:00:00Z`);
    const first = new Date(noon - DAYS_BEFORE * DAY_MS).toISOString().slice(0, 10);
    const since = now - (DAYS_BEFORE + 2) * DAY_MS;
    const inWindow = (times: readonly number[]) =>
      times.filter((at) => format.format(at) >= first).length;
    return {
      messages: inWindow(sources.runs.writtenBy(agentId, since)),
      tasksDone: inWindow(sources.board.reads.doneBy(agentId, since)),
    };
  }
  return {
    ...agents,
    get: async (...input: Parameters<Get>) => {
      const agent = await agents.get(...input);
      return { ...agent, stats: stats(agent.id) };
    },
  };
}
