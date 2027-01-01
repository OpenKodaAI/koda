import type { AgentLiveItem } from '@koda/contracts/entities/status';
import { listNeedsYou, needsYou } from '../inbox/needs-you';
import { StreamQueue } from '../simulator/stream-queue';
import type { MockContext, MockHandlers } from './types';

/**
 * The first items of a stream started from scratch: one per agent that is not archived, as the
 * real Core sends them (L10 §3.3), oldest change first. An agent no run or simulator touched yet
 * gets its first item now, with its stored mood.
 */
function initialItems(ctx: MockContext): AgentLiveItem[] {
  const agents = ctx.state.agents.filter((agent) => agent.state !== 'archived');
  for (const agent of agents) {
    if (!ctx.sim.live.get(agent.id))
      ctx.sim.live.set(agent.id, { mood: agent.mood, activity: null, workingCount: 0 });
  }
  const ids = new Set(agents.map((agent) => agent.id as string));
  return ctx.sim.live
    .snapshot()
    .filter((item) => ids.has(item.agentId))
    .sort((a, b) => a.seq - b.seq);
}

/** `agents.live` (L10 §3.3): the items after `after` (or one per agent), then live ones. */
async function* agentsLive(
  ctx: MockContext,
  after: number | undefined,
): AsyncGenerator<AgentLiveItem, void, undefined> {
  const queue = new StreamQueue<AgentLiveItem>(ctx.kernel.timers, ctx.signal);
  const off = ctx.sim.live.subscribe((item) => queue.push(item));
  try {
    let sent = after ?? 0;
    const first = ctx.sim.live.resumable(after) ? ctx.sim.live.since(after) : initialItems(ctx);
    for (const item of first) {
      sent = Math.max(sent, item.seq);
      yield item;
    }
    for (;;) {
      // The simulator already holds each agent to one item per 250 ms.
      const items = await queue.next(0);
      if (items === undefined) return;
      for (const item of items) {
        if (item.seq <= sent) continue;
        sent = item.seq;
        yield item;
      }
    }
  } finally {
    off();
  }
}

export const liveHandlers: MockHandlers = {
  'agents.live': (input, ctx) =>
    agentsLive(ctx, typeof input.after === 'number' ? input.after : undefined),
  'needsYou.list': (input, ctx) => listNeedsYou(ctx, input),
  'needsYou.count': (_input, ctx) => {
    const rows = needsYou(ctx);
    const oldest = rows[0];
    return { count: rows.length, ...(oldest ? { oldestPendingSince: oldest.pendingSince } : {}) };
  },
};
