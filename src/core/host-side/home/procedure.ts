import { MemoryKindSchema, MemoryScopeSchema } from '@koda/contracts/entities/memory';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { BadAnswer } from '../../link';
import type { HomeClient, Reply } from './ports';
import { ReplySchema } from './store';

/** Which procedure of the desktop carries a tool (L24b §5.19), and what comes back. */

interface Sent {
  rootRunId: string;
  runId: string;
  callId: string;
  tool: string;
  input: unknown;
  replay?: Parameters<HomeClient['memory']['write']>[0]['replay'];
}

const SKILLS = { create_skill: 'create', revise_skill: 'revise' } as const;
const isSkill = (tool: string): tool is keyof typeof SKILLS => Object.hasOwn(SKILLS, tool);
const READS: ReadonlySet<string> = new Set([
  ...['memory_search', 'knowledge_search', 'task_list', 'task_get', 'routine_list'],
]);
export const isRead = (tool: string) => READS.has(tool);

/** The name of the procedure, as `home.deferred_result` shows it. */
export function serviceOf(tool: string): string {
  if (tool === 'memory_search') return 'home.memory.search';
  if (tool === 'knowledge_search') return 'home.knowledge.search';
  if (tool === 'remember' || tool === 'forget_memory') return 'home.memory.write';
  if (tool.startsWith('task_')) return 'home.tasks.call';
  if (tool.startsWith('routine_')) return 'home.routines.call';
  if (isSkill(tool)) return 'home.skills.write';
  if (tool === 'delegate' || tool.startsWith('channel_')) return 'home.workers.start';
  throw new KodaError('tool.unavailable', { detail: 'not a tool of the desktop' });
}

const parsed = <T>(schema: z.ZodType<T>, value: unknown, path: string): T => {
  const answer = schema.safeParse(value);
  if (!answer.success) throw new BadAnswer(path);
  return answer.data;
};

export async function sendWrite(home: HomeClient, sent: Sent): Promise<Reply> {
  const { tool, replay, input, ...who } = sent;
  const service = serviceOf(tool);
  // The contract gives ids their form. The desktop refuses one that has another.
  const call = { ...who, input, ...(replay ? { replay } : {}) } as never as Parameters<
    HomeClient['tasks']['call']
  >[0];
  const answerOf = ({ result }: { result: unknown }) => parsed(ReplySchema, result, service);
  if (service === 'home.memory.write')
    return answerOf(await home.memory.write({ ...call, op: tool } as never));
  if (service === 'home.tasks.call') return answerOf(await home.tasks.call({ ...call, tool }));
  if (service === 'home.routines.call')
    return answerOf(await home.routines.call({ ...call, tool }));
  if (isSkill(tool)) return answerOf(await home.skills.write({ ...call, op: SKILLS[tool] }));
  const started = await home.workers.start({ ...call, tool });
  if ('result' in started) return answerOf(started);
  return { status: 'worker', workerRunId: started.workerRunId, where: started.where };
}

const Query = z.object({
  query: z.string(),
  limit: z.int().min(1).max(100).default(10),
  item_ids: z.array(z.string()).optional(),
  kind: MemoryKindSchema.optional(),
  scope: MemoryScopeSchema.optional(),
});
const Found = z.object({
  output: z.unknown(),
  untrusted: z.boolean(),
  level: z.enum(['exposed', 'tainted']).optional(),
});
export type Found = z.output<typeof Found>;

/** What a run begins with (L11 §5.5, L13 §5.6). */
export async function sendBegin(
  home: HomeClient,
  from: 'memory' | 'knowledge',
  who: { rootRunId: string; runId: string },
  query: string,
): Promise<Found> {
  const run = who as { rootRunId: never; runId: never };
  const { result } = await home[from].search({ ...run, query, limit: 1, start: true });
  return parsed(Found, result, `home.${from}.search`);
}

export async function sendRead(
  home: HomeClient,
  { tool, input, callId, ...who }: Omit<Sent, 'replay'>,
): Promise<Found> {
  const run = who as { rootRunId: never; runId: never };
  const service = serviceOf(tool);
  const answerOf = ({ result }: { result: unknown }) => parsed(Found, result, service);
  if (tool === 'memory_search' || tool === 'knowledge_search') {
    const { query, limit, item_ids: itemIds, kind, scope } = Query.parse(input);
    if (tool === 'memory_search') {
      const only = { ...(kind ? { kind } : {}), ...(scope ? { scope } : {}) };
      return answerOf(await home.memory.search({ ...run, query, limit, ...only }));
    }
    return answerOf(
      await home.knowledge.search({ ...run, query, limit, ...(itemIds ? { itemIds } : {}) }),
    );
  }
  const call = { ...run, callId: callId as never, tool, input: input as never };
  return answerOf(
    tool === 'routine_list' ? await home.routines.call(call) : await home.tasks.call(call),
  );
}
