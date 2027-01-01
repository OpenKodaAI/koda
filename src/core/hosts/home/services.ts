import { KodaError } from '../../kernel';
import type { HomeServices } from '../link/ports';
import type { Check } from './check';
import type { HomeFound, HomeReply, HomeRun, HostHomeDeps } from './ports';
import { createTargets } from './targets';

/** `home.*` (L24b §3.2, §5.19), for one host. Every call goes through the check before its owner. */

/** The host queues an eleventh by itself. One that arrives anyway is told to come again. */
const AT_ONCE = 10;
/** Past this the host may have stopped waiting, and keeps the call for its backlog. */
const LATE_MS = 25_000;

interface Caller {
  rootRunId: string;
  runId: string;
}
interface Write extends Caller {
  callId: string;
  input: unknown;
  replay?:
    | {
        seq: number;
        recordedAt: number;
        taint: 'clean' | 'exposed' | 'tainted';
        sources: { kind: string; ref?: string | undefined }[];
        instructionSource: 'owner' | 'agent' | 'external';
        unattended: boolean;
        mode: string;
        chainDepth: number;
      }
    | undefined;
}

const SKILLS = { create: 'create_skill', revise: 'revise_skill' } as const;
/** Tools that change nothing, by the procedure that carries them. */
const READS: ReadonlySet<string> = new Set(['task_list', 'task_get', 'routine_list']);
const MEMORY: ReadonlySet<string> = new Set(['remember', 'forget_memory']);
const TASKS: ReadonlySet<string> = new Set(['task_create', 'task_update', 'task_comment']);
const waits = (input: unknown) =>
  typeof input === 'object' && input !== null && 'wait' in input && input.wait === true;
const json = (value: unknown) => JSON.parse(JSON.stringify(value ?? null)) as never;

export function createHomeServices(
  deps: Pick<HostHomeDeps, 'clock' | 'owners' | 'probed' | 'killed' | 'answered'> & {
    check: Check;
    /** The host may have given up on an answer. What it kept is asked for (§5.19). */
    late(hostId: string): void;
  },
) {
  const { clock, owners, check } = deps;
  const targets = createTargets(owners);
  const busy = new Map<string, number>();

  async function counted<T>(hostId: string, runId: string, work: () => Promise<T>): Promise<T> {
    const key = `${hostId} ${runId}`;
    const now = busy.get(key) ?? 0;
    if (now >= AT_ONCE) throw new KodaError('host.busy');
    busy.set(key, now + 1);
    const began = clock.now();
    try {
      return await work();
    } finally {
      const left = (busy.get(key) ?? 1) - 1;
      if (left > 0) busy.set(key, left);
      else busy.delete(key);
      if (clock.now() - began >= LATE_MS) deps.late(hostId);
    }
  }

  /** A first connection has calls before its probe has ended. No rule can decide them yet. */
  function decidable(hostId: string): void {
    if (!deps.probed(hostId)) throw new KodaError('host.busy');
  }

  /** While the switch is engaged only an answer that is here already is said again (L09 §5.16). */
  function alive(hostId: string, callId?: string): void {
    if (deps.killed(hostId) && !(callId && deps.answered(hostId, callId)))
      throw new KodaError('guardrail.killed');
  }

  return (hostId: string): HomeServices => {
    async function write(
      service: string,
      tool: string,
      { rootRunId, runId, callId, input, replay }: Write,
    ): Promise<HomeReply> {
      const asked = { hostId, rootRunId, runId, service, callId, replayed: replay !== undefined };
      return counted(hostId, runId, async () => {
        try {
          await check.run(asked, targets.tool(tool, input));
        } catch (error) {
          // The host stores this as the answer: nobody can allow the call later (§3.2).
          if (replay && error instanceof KodaError && error.code === 'rpc.forbidden')
            return { status: 'failed', code: error.code };
          throw error;
        }
        decidable(hostId);
        const call = { hostId, callId, rootRunId, runId, tool, input };
        if (!replay) return owners.write(call);
        const sources = replay.sources.map(({ kind, ref }) => (ref ? `${kind}:${ref}` : kind));
        return owners.write({ ...call, replay: { ...replay, sources, waits: waits(input) } });
      });
    }
    async function found(
      service: string,
      { rootRunId, runId }: Caller,
      may: (run: HomeRun) => boolean,
      ask: (run: HomeRun) => Promise<HomeFound>,
    ) {
      const run = await check.run({ hostId, rootRunId, runId, service, replayed: false }, may);
      alive(hostId);
      decidable(hostId);
      return counted(hostId, runId, async () => ({ result: json(await ask(run)) }));
    }
    const read = (
      service: string,
      tool: string,
      who: Caller,
      input: unknown,
      may: (run: HomeRun) => boolean,
      signal: AbortSignal | undefined,
    ) => found(service, who, may, (run) => owners.read(run, tool, input, signal));
    /** A tool that the procedure does not carry is a call that this desktop does not know. */
    const only = (tools: ReadonlySet<string>, tool: string) => {
      if (!tools.has(tool)) throw new KodaError('rpc.invalid_input', { detail: 'tool' });
    };
    const written = async (service: string, tool: string, call: Write) => ({
      result: json(await write(service, tool, call)),
    });

    return {
      memory: {
        search({ query, limit, kind, scope, start, ...who }, { signal }) {
          const may = targets.tool('memory_search', null);
          if (start)
            return found('memory.search', who, may, (run) =>
              owners.begin(run, 'memory', query, signal),
            );
          const input = { query, limit, ...(kind ? { kind } : {}), ...(scope ? { scope } : {}) };
          return read('memory.search', 'memory_search', who, input, may, signal);
        },
        async write({ op, ...call }) {
          only(MEMORY, op);
          return written('memory.write', op, call);
        },
      },
      knowledge: {
        search({ query, limit, itemIds, start, ...who }, { signal }) {
          const may = targets.knowledge(itemIds);
          if (start)
            return found('knowledge.search', who, may, (run) =>
              owners.begin(run, 'knowledge', query, signal),
            );
          const input = { query, limit, ...(itemIds ? { item_ids: itemIds } : {}) };
          return read('knowledge.search', 'knowledge_search', who, input, may, signal);
        },
      },
      tasks: {
        async call({ tool, ...call }, { signal }) {
          if (READS.has(tool) && tool !== 'routine_list')
            return read('tasks.call', tool, call, call.input, targets.tool(tool, null), signal);
          only(TASKS, tool);
          return written('tasks.call', tool, call);
        },
      },
      routines: {
        async call({ tool, ...call }, { signal }) {
          if (tool === 'routine_list')
            return read('routines.call', tool, call, call.input, targets.tool(tool, null), signal);
          if (!tool.startsWith('routine_'))
            throw new KodaError('rpc.invalid_input', { detail: 'tool' });
          return written('routines.call', tool, call);
        },
      },
      skills: {
        write: ({ op, ...call }) => written('skills.write', SKILLS[op], call),
      },
      blobs: {
        async read({ id, offset, length, ...who }) {
          const run = await check.run(
            { hostId, ...who, service: 'blobs.read', replayed: false },
            (one) => owners.given(one.sessionId, id),
          );
          alive(hostId);
          return counted(hostId, run.runId, () => owners.bytes(id, offset, length));
        },
      },
      workers: {
        async start({ tool, ...call }) {
          if (tool !== 'delegate' && !tool.startsWith('channel_'))
            throw new KodaError('rpc.invalid_input', { detail: 'tool' });
          const reply = await write('workers.start', tool, call);
          if (reply.status === 'worker' && reply.where === 'desktop')
            return { workerRunId: reply.workerRunId as never, where: 'desktop' as const };
          return { result: json(reply) };
        },
      },
      mcp: {
        async call({ callId, serverId, tool, input, hostDecision, ...who }, { signal }) {
          const service = 'mcp.call';
          const asked = { hostId, ...who, service, callId, replayed: false };
          const run = await check.run(asked, targets.mcp(serverId, tool));
          alive(hostId, callId);
          decidable(hostId);
          return counted(hostId, run.runId, async () => ({
            result: json(
              await owners.mcp(
                run,
                { callId, serverId, tool, input, hostVerdict: hostDecision.verdict },
                signal,
              ),
            ),
          }));
        },
      },
      vault: {
        async requestFill({ rootRunId, runId, ...call }, { signal }) {
          const { callId, secretRef } = call;
          const asked = { hostId, rootRunId, runId, service: 'vault.requestFill', callId };
          const run = await check.run({ ...asked, replayed: false }, targets.vault(secretRef));
          alive(hostId, callId);
          decidable(hostId);
          return counted(hostId, runId, async () => {
            const reply = await owners.fill(run, call, signal);
            return reply as Extract<typeof reply, { status: 'filled_sent' }>;
          });
        },
      },
    };
  };
}
