import { isDeepStrictEqual } from 'node:util';
import { AgentLiveItemSchema, type AgentLiveItem } from '@koda/contracts/entities/status';
import type { ChangeFeed } from '../../db';
import { isRemotePrincipal, type Principal } from '@koda/contracts/principal';
import {
  KodaError,
  Waker,
  type CancelTimer,
  type Clock,
  type DomainBus,
  type EventBus,
  type KernelEvents,
  type Logger,
} from '../../kernel';
import { activityOf, moodOf, workingCount } from './mood';
import type {
  AgentContextUsage,
  ConversationTitles,
  FailureNotices,
  LiveAgents,
  RunFactsSource,
} from './ports';

/**
 * `agents.live` (L10 §3.3, §5.6): one item per agent whose mood, activity line, working count or
 * context usage changed, at most one per agent per 250 ms, latest value wins for a slow reader.
 *
 * Nothing runs while nobody listens: the feed and usage handlers attach with the first stream and
 * detach with the last, and so do the mood timers (rows 7 and 8 expire by `Clock.setTimer`, §5.6.1).
 */

/**
 * The used share (0–1, 3 decimals) of the window of a context snapshot; null when there is no
 * snapshot or it has no limit (unknown, never 0). The renderer's `contextShare` reads the same.
 */
export function contextShareOf(usage: AgentLiveItem['contextUsage']): number | null {
  if (!usage || usage.limitTokens <= 0) return null;
  const used = usage.categories.reduce((sum, category) => sum + category.tokens, 0);
  return Math.round(Math.min(1, used / usage.limitTokens) * 1000) / 1000;
}

/** What a view of an agent shows of its live facts. */
export function agentViewFacts(facts: Omit<AgentLiveItem, 'seq'>) {
  return {
    mood: facts.mood,
    workingCount: facts.workingCount,
    contextUsage: contextShareOf(facts.contextUsage),
  };
}

/** At most one item per agent in this window (L10 §3.3). */
export const AGENT_COALESCE_MS = 250;
const FEED_PAGE = 500;

type Facts = Omit<AgentLiveItem, 'seq'>;

export interface AgentLiveDeps {
  clock: Clock;
  feed: ChangeFeed;
  bus: EventBus<KernelEvents>;
  domainBus: DomainBus;
  logger: Logger;
  facts: RunFactsSource;
  agents: LiveAgents;
  titles: ConversationTitles;
  notices: FailureNotices;
  context: AgentContextUsage;
}

export interface AgentLive {
  /** The current facts of every non-archived agent (no stream, no timers). */
  snapshot(): AgentLiveItem[];
  /** One agent's current facts (no stream, no timers): what the agent views show. */
  factsOf(agent: { id: string; paused: boolean }): Facts;
  /** The same for a page of agents, with one statement per kind of row (R5686). */
  factsOfAll(agents: readonly { id: string; paused: boolean }[]): Map<string, Facts>;
  /**
   * All agents first, then changes; ends when `signal` aborts. A remote principal gets activity
   * lines without params (conversation titles, tool targets stay on the desktop, as on
   * `status.watch`); streams are capped like L22's (adv-m3 renderer #12).
   */
  watch(signal: AbortSignal, principal?: Principal): AsyncGenerator<AgentLiveItem>;
  /** Streams currently open (tests, idle checks). */
  streams(): number;
  stop(): void;
}

interface Subscriber {
  items: Map<string, AgentLiveItem>;
  waker: Waker<'item'>;
  principal: Principal;
}

/** The same caps as `status.watch` (L22 §5.7): 16 in all, 8 per principal, 4 for this computer. */
export const MAX_LIVE_STREAMS = 16;
const MAX_PER_PRINCIPAL = 8;
const LOCAL_RESERVED = 4;

/** What a principal may see of an item: a remote one gets activity keys without params. */
export function liveForPrincipal(item: AgentLiveItem, principal: Principal): AgentLiveItem {
  if (!isRemotePrincipal(principal) || item.activity === null) return item;
  return { ...item, activity: { key: item.activity.key } };
}

export function createAgentLive(deps: AgentLiveDeps): AgentLive {
  const { clock } = deps;
  const subs = new Set<Subscriber>();
  const last = new Map<string, Facts>();
  const lastEmitAt = new Map<string, number>();
  const pending = new Set<string>();
  const moodTimers = new Map<string, CancelTimer>();
  let seq = 0;
  let cursor = 0;
  let flushTimer: CancelTimer | undefined;
  let allDirty = false;
  let offHandlers: (() => void)[] = [];

  function evaluate(
    agent: { id: string; paused: boolean },
    timers = true,
    facts = deps.facts.forAgent(agent.id),
    contextUsage = deps.context.forAgent(agent.id),
  ): Facts {
    const result = moodOf({
      paused: agent.paused,
      facts,
      now: clock.now(),
      failureUnread: (runId) => deps.notices.unread(runId),
    });
    if (timers) moodTimers.get(agent.id)?.();
    if (timers) moodTimers.delete(agent.id);
    if (timers && result.expiresIn !== null) {
      moodTimers.set(
        agent.id,
        clock.setTimer(result.expiresIn, () => {
          moodTimers.delete(agent.id);
          markDirty(agent.id);
        }),
      );
    }
    const parsed = AgentLiveItemSchema.parse({
      seq: 0,
      agentId: agent.id,
      mood: result.mood,
      activity: activityOf(result.mood, result.run, (id) => deps.titles.title(id)),
      workingCount: workingCount(facts),
      contextUsage,
    });
    return {
      agentId: parsed.agentId,
      mood: parsed.mood,
      activity: parsed.activity,
      workingCount: parsed.workingCount,
      contextUsage: parsed.contextUsage,
    };
  }

  function evaluateAll(agents: readonly { id: string; paused: boolean }[]) {
    const ids = agents.map((agent) => agent.id);
    const facts = deps.facts.forAgents?.(ids);
    const usage = deps.context.forAgents?.(ids);
    return new Map(
      agents.map((agent) => [
        agent.id,
        evaluate(
          agent,
          false,
          facts ? (facts.get(agent.id) ?? []) : undefined,
          usage ? (usage.get(agent.id) ?? null) : undefined,
        ),
      ]),
    );
  }

  function emit(value: Facts): void {
    if (isDeepStrictEqual(last.get(value.agentId), value)) return;
    last.set(value.agentId, value);
    lastEmitAt.set(value.agentId, clock.now());
    const item: AgentLiveItem = { seq: ++seq, ...value };
    for (const sub of subs) {
      sub.items.set(value.agentId, item);
      sub.waker.notify('item');
    }
  }

  function flush(): void {
    flushTimer = undefined;
    if (subs.size === 0) return;
    const now = clock.now();
    const agents = new Map(deps.agents.list().map((a) => [a.id, a]));
    if (allDirty) {
      allDirty = false;
      for (const id of agents.keys()) pending.add(id);
      for (const id of last.keys()) pending.add(id);
    }
    let wait: number | null = null;
    for (const id of [...pending]) {
      const agent = agents.get(id);
      if (!agent) {
        pending.delete(id);
        last.delete(id);
        lastEmitAt.delete(id);
        moodTimers.get(id)?.();
        moodTimers.delete(id);
        continue;
      }
      const due = (lastEmitAt.get(id) ?? Number.NEGATIVE_INFINITY) + AGENT_COALESCE_MS - now;
      if (due > 0) {
        wait = wait === null ? due : Math.min(wait, due);
        continue;
      }
      pending.delete(id);
      try {
        emit(evaluate(agent));
      } catch (error) {
        deps.logger.warn('agent live facts failed', { error });
      }
    }
    if (wait !== null) flushTimer = clock.setTimer(wait, flush);
  }

  function schedule(): void {
    if (subs.size === 0) return;
    // Leading edge: an agent whose 250 ms window is open is emitted now; the others wait.
    flushTimer?.();
    flush();
  }

  function markDirty(agentId: string): void {
    pending.add(agentId);
    schedule();
  }

  function onFeed(): void {
    for (;;) {
      const read = deps.feed.read(cursor, FEED_PAGE);
      if (read.type === 'resync') {
        cursor = read.head;
        allDirty = true;
        break;
      }
      cursor = read.cursor;
      for (const row of read.items) {
        if (row.topic === 'agents' && row.entityId) pending.add(row.entityId);
        // The inbox item of a failed run was read: an `error` mood may end (§5.6.1 row 7).
        if (row.topic === 'inbox') {
          for (const [id, facts] of last) if (facts.mood === 'error') pending.add(id);
        }
      }
      if (read.items.length < FEED_PAGE) break;
    }
    schedule();
  }

  function attach(): void {
    cursor = deps.feed.head();
    offHandlers = [
      deps.bus.on('feed.appended', onFeed),
      // X's context usage moves with the call that reported usage.
      deps.domainBus.on('usage.recorded', (event) => {
        if (event.agentId) markDirty(event.agentId);
      }),
    ];
  }

  function detach(): void {
    for (const off of offHandlers) off();
    offHandlers = [];
    flushTimer?.();
    flushTimer = undefined;
    for (const cancel of moodTimers.values()) cancel();
    moodTimers.clear();
    pending.clear();
    last.clear();
    lastEmitAt.clear();
    allDirty = false;
  }

  return {
    snapshot() {
      return [...evaluateAll(deps.agents.list()).values()].map((facts) => ({ seq, ...facts }));
    },
    factsOf: (agent) => evaluate(agent, false),
    factsOfAll: evaluateAll,
    streams: () => subs.size,
    async *watch(signal, principal = 'local-desktop') {
      if (signal.aborted) return;
      const all = [...subs];
      const remote = isRemotePrincipal(principal);
      if (
        all.filter((s) => s.principal === principal).length >= MAX_PER_PRINCIPAL ||
        all.length >= MAX_LIVE_STREAMS ||
        (remote &&
          all.filter((s) => isRemotePrincipal(s.principal)).length >=
            MAX_LIVE_STREAMS - LOCAL_RESERVED)
      ) {
        throw new KodaError('agents.too_many_subscribers');
      }
      if (subs.size === 0) attach();
      const sub: Subscriber = { items: new Map(), waker: new Waker(clock), principal };
      subs.add(sub);
      try {
        for (const agent of deps.agents.list()) {
          let value = last.get(agent.id);
          if (!value) {
            value = evaluate(agent);
            last.set(agent.id, value);
            lastEmitAt.set(agent.id, clock.now());
          }
          yield liveForPrincipal({ seq: ++seq, ...value }, principal);
        }
        while (!signal.aborted) {
          if (sub.items.size === 0) {
            if ((await sub.waker.wait(null, signal)) === 'abort') break;
            continue;
          }
          const batch = [...sub.items.values()].sort((a, b) => a.seq - b.seq);
          sub.items.clear();
          for (const item of batch) yield liveForPrincipal(item, principal);
        }
      } finally {
        subs.delete(sub);
        if (subs.size === 0) detach();
      }
    },
    stop() {
      subs.clear();
      detach();
    },
  };
}
