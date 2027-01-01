import type { AgentLiveItem } from '@koda/contracts/entities/status';
import type { KeyText } from '@koda/contracts/text';
import type { Timers } from '../../transport/types';

/** L10 §3.3: at most one `agents.live` item per agent per 250 ms. */
export const LIVE_COALESCE_MS = 250;
/** Items kept for a resume with `after` (older resumes start from the current state). */
const LIVE_RING = 1_000;

/** One agent's live state as the simulator and the scripted runs set it. */
export interface MockAgentLive {
  mood: AgentLiveItem['mood'];
  activity: KeyText | null;
  workingCount: number;
}

interface Slot {
  lastAt: number | undefined;
  pending: MockAgentLive | undefined;
  timer: unknown;
}

/**
 * The live facts of the mock Core's agents (`agents.live`, L10 §3.3): the current state per agent
 * and a ring of numbered items, coalesced per agent to one item per 250 ms. Activity is a message
 * key with params (the view mapper translates it), never prose.
 */
export class MockLive {
  private seq = 0;
  private readonly items: AgentLiveItem[] = [];
  private readonly current = new Map<string, AgentLiveItem>();
  private readonly slots = new Map<string, Slot>();
  private readonly listeners = new Set<(item: AgentLiveItem) => void>();

  constructor(private readonly timers: Timers) {}

  get head(): number {
    return this.seq;
  }

  get(agentId: string): AgentLiveItem | undefined {
    return this.current.get(agentId);
  }

  /** The mood last set, also while its item waits for the end of the 250 ms window. */
  mood(agentId: string): MockAgentLive['mood'] | undefined {
    return this.slots.get(agentId)?.pending?.mood ?? this.current.get(agentId)?.mood;
  }

  /** Every agent that has a live state now. */
  snapshot(): AgentLiveItem[] {
    return [...this.current.values()];
  }

  /** Sets an agent's live state; emitted now, or at the end of its 250 ms window. */
  set(agentId: string, live: MockAgentLive): void {
    const slot = this.slots.get(agentId) ?? {
      lastAt: undefined,
      pending: undefined,
      timer: undefined,
    };
    this.slots.set(agentId, slot);
    const now = this.timers.now();
    if (slot.lastAt === undefined || now - slot.lastAt >= LIVE_COALESCE_MS) {
      if (slot.timer !== undefined) this.timers.clearTimeout(slot.timer);
      slot.timer = undefined;
      slot.pending = undefined;
      this.emit(agentId, live, slot);
      return;
    }
    slot.pending = live;
    if (slot.timer !== undefined) return;
    slot.timer = this.timers.setTimeout(
      () => {
        slot.timer = undefined;
        const pending = slot.pending;
        slot.pending = undefined;
        if (pending) this.emit(agentId, pending, slot);
      },
      LIVE_COALESCE_MS - (now - slot.lastAt),
    );
  }

  /** True when `after` is a cursor the ring still holds (a resume), not a start from scratch. */
  resumable(after: number | undefined): after is number {
    const oldest = this.items[0]?.seq ?? this.seq + 1;
    return after !== undefined && after >= oldest - 1;
  }

  /** Items after `after`; with no cursor (or one older than the ring), the current states. */
  since(after: number | undefined): AgentLiveItem[] {
    if (!this.resumable(after)) return this.snapshot();
    return this.items.filter((item) => item.seq > after);
  }

  subscribe(listener: (item: AgentLiveItem) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Stops pending windows (the mock Core is disposed with its timers). */
  dispose(): void {
    for (const slot of this.slots.values()) {
      if (slot.timer !== undefined) this.timers.clearTimeout(slot.timer);
    }
    this.slots.clear();
  }

  private emit(agentId: string, live: MockAgentLive, slot: Slot): void {
    slot.lastAt = this.timers.now();
    this.seq += 1;
    const item: AgentLiveItem = {
      seq: this.seq,
      agentId: agentId as AgentLiveItem['agentId'],
      mood: live.mood,
      activity: live.activity,
      workingCount: live.workingCount,
      contextUsage: null,
    };
    this.current.set(agentId, item);
    this.items.push(item);
    if (this.items.length > LIVE_RING) this.items.shift();
    for (const listener of [...this.listeners]) listener(item);
  }
}
