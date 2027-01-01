import * as z from 'zod';
import type { HomeOwners, HomeRun } from './ports';

/**
 * What a call is about, against what the bundle of its run was given (L24b §3.2). A task is not
 * here: which task an agent may change is the rule of the tasks (L17 §3.4), and it is asked with the
 * agent of the calling run.
 */

const Named = z.object({ name: z.string() });
const Routine = z.object({ routine_id: z.string() });
const Worker = z.object({ agent_id: z.string().optional(), agentId: z.string().optional() });

export function createTargets(owners: Pick<HomeOwners, 'skill' | 'routine'>) {
  /** Something that this tree made itself is too new for its bundle. */
  const own = (run: HomeRun, made: { rootRunId: string | null } | undefined) =>
    made !== undefined && made.rootRunId === run.rootRunId;

  function skill(run: HomeRun, input: unknown): boolean {
    const named = Named.safeParse(input);
    // What has no name is no input, and the owner says so.
    if (!named.success) return true;
    const found = owners.skill(run.agentId, named.data.name);
    return !found || run.grants.skillIds.includes(found.id as never) || own(run, found);
  }
  function routine(run: HomeRun, input: unknown): boolean {
    const named = Routine.safeParse(input);
    if (!named.success) return true;
    const { routine_id: id } = named.data;
    return run.grants.routineIds.includes(id as never) || own(run, owners.routine(id));
  }
  function worker(run: HomeRun, input: unknown): boolean {
    const { agent_id: target, agentId = target } = Worker.catch({}).parse(input);
    return agentId === undefined || run.grants.workerAgentIds.includes(agentId as never);
  }

  return {
    tool(tool: string, input: unknown) {
      return (run: HomeRun): boolean => {
        if (!run.grants.tools.includes(tool)) return false;
        if (tool === 'remember' || tool === 'forget_memory' || tool === 'memory_search')
          return run.grants.memoryAgentId === run.agentId;
        if (tool === 'revise_skill') return skill(run, input);
        if (tool === 'routine_create' || tool === 'routine_list') return true;
        if (tool.startsWith('routine_')) return routine(run, input);
        if (tool === 'delegate' || tool.startsWith('channel_')) return worker(run, input);
        return true;
      };
    },
    knowledge:
      (itemIds: readonly string[] | undefined) =>
      ({ grants }: HomeRun): boolean =>
        grants.tools.includes('knowledge_search') &&
        (itemIds ?? []).every((id) => grants.knowledgeItemIds.includes(id as never)),
    mcp:
      (serverId: string, tool: string) =>
      ({ grants }: HomeRun): boolean =>
        grants.mcp.some((one) => one.serverId === serverId && one.tools.includes(tool)),
    vault:
      (ref: string) =>
      ({ grants }: HomeRun): boolean =>
        grants.vaultEntries.includes(ref as never),
  };
}
