import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { Worker, WorkerState } from '@koda/contracts/entities/workers';
import { WORKER_LIMITS, WORKERS_PAGE_MAX } from '../../limits';
import { refuse } from '../automations/refuse';
import { fail, optionalKey, result, str } from '../kernel';
import type { ConversationLog, StoredMessage } from '../simulator/sessions';
import { paginate } from './lists';
import type { MockContext, MockHandler, MockHandlers } from './types';

/**
 * `workers.*` of the mock Core (L19 §3.1, §3.2, §5.7). The cards of the demo transcripts are the
 * workers: a command changes the newest card of its worker, as the Core updates it.
 */

type Card = Extract<MessageBlockEntity, { type: 'worker' }>;

interface Found {
  log: ConversationLog;
  stored: StoredMessage;
  index: number;
  card: Card & { workerId: string };
}

const STATES: Record<Card['event'], WorkerState> = {
  started: 'running',
  update: 'running',
  finished: 'finished',
  failed: 'failed',
  stopped: 'stopped',
  cancelled: 'cancelled',
};
const FINAL = new Set<WorkerState>(['finished', 'failed', 'cancelled']);

/** The newest card of every worker of a conversation, newest worker first. */
function cards(ctx: MockContext, conversationId: string): Found[] {
  const log = ctx.sim.sessions.log(conversationId);
  const found = new Map<string, Found>();
  for (const stored of log.messages)
    stored.message.blocks.forEach((block, index) => {
      if (block.type !== 'worker' || block.workerId === undefined) return;
      found.set(block.workerId, {
        log,
        stored,
        index,
        card: { ...block, workerId: block.workerId },
      });
    });
  return [...found.values()].reverse();
}

function find(ctx: MockContext, workerId: string): Found {
  for (const conversationId of ctx.state.conversations.keys()) {
    const hit = cards(ctx, conversationId).find(({ card }) => card.workerId === workerId);
    if (hit) return hit;
  }
  return fail('rpc.not_found', workerId);
}

const agentOf = (ctx: MockContext, { card }: Found) =>
  card.workerConversationId
    ? ctx.state.conversations.get(card.workerConversationId)?.agentIds[0]
    : undefined;

function view(ctx: MockContext, found: Found): Worker {
  const { card } = found;
  const agentId = agentOf(ctx, found);
  return {
    workerId: card.workerId as Worker['workerId'],
    runId: card.workerId as Worker['runId'],
    ...(card.workerConversationId
      ? { workerConversationId: card.workerConversationId as `cnv_${string}` }
      : {}),
    name: card.name.slice(0, WORKER_LIMITS.nameMax),
    ...(agentId ? { agentId } : {}),
    state: STATES[card.event],
    ...(card.summary ? { summary: card.summary.slice(0, WORKER_LIMITS.summaryMax) } : {}),
    at: card.at,
  };
}

function show(ctx: MockContext, { log, stored, index, card }: Found, changes: Partial<Card>): void {
  ctx.sim.sessions.updateBlock(
    log,
    stored,
    index,
    { ...card, at: ctx.kernel.iso(), ...changes },
    'worker',
  );
}

function reassign(ctx: MockContext, found: Found, agentId: string): string {
  if (FINAL.has(STATES[found.card.event])) fail('worker.final');
  const agent = ctx.state.agents.find((row) => row.id === agentId);
  if (agent?.state === 'archived') refuse('agent.archived', { id: agentId });
  const chat = ctx.state.conversation(found.log.conversationId);
  if (!agentOf(ctx, found) || !chat.agentIds.some((id) => id === agentId))
    refuse('channel.not_member', { agentId });
  const workerId = ctx.kernel.newId('run');
  const { stored, log } = found;
  const { workerConversationId: _chat, conversationId: _link, ...card } = found.card;
  // The new card goes next to the old one.
  stored.message.blocks.splice(found.index + 1, 0, {
    ...card,
    workerId,
    event: 'started',
    name: agent?.name ?? card.name,
    at: ctx.kernel.iso(),
  });
  show(ctx, { ...found, stored, log }, { event: 'cancelled' });
  return workerId;
}

const command =
  (
    path: string,
    run: (found: Found, ctx: MockContext, input: Record<string, unknown>) => unknown,
  ) =>
  (...[input, ctx]: Parameters<MockHandler>) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      const value = run(find(ctx, str(input, 'workerId')), ctx, input) ?? { ok: true };
      return result(value, ctx.kernel.head);
    });

export const workerHandlers: MockHandlers = {
  'workers.list': (input, ctx) => {
    const rows = cards(ctx, str(input, 'conversationId'))
      .map((found) => view(ctx, found))
      .filter((row) => input.state === undefined || row.state === input.state);
    return paginate(rows, input, WORKERS_PAGE_MAX, WORKERS_PAGE_MAX);
  },
  'workers.stop': command('workers.stop', (found, ctx) => {
    if (STATES[found.card.event] !== 'running') fail('worker.not_active');
    show(ctx, found, { event: 'stopped' });
  }),
  'workers.continue': command('workers.continue', (found, ctx) => {
    if (STATES[found.card.event] !== 'stopped') fail('worker.not_stopped');
    show(ctx, found, { event: 'update' });
    return { runId: ctx.kernel.newId('run') };
  }),
  'workers.reassign': command('workers.reassign', (found, ctx, input) => ({
    workerId: reassign(ctx, found, str(input, 'agentId')),
  })),
  'workers.cancel': command('workers.cancel', (found, ctx) => {
    if (FINAL.has(STATES[found.card.event])) fail('worker.final');
    show(ctx, found, { event: 'cancelled' });
  }),
};
