import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import { fixtureId, type MockKernel } from '../kernel';
import type { MockState } from '../state';
import type { MockLive } from './live';
import type { MockRuns } from './runs';

/** Moods that mean the agent is doing something right now (the status bar's "running"). */
const BUSY: ReadonlySet<string> = new Set(['thinking', 'working', 'speaking']);

/** How long a stopped agent rests before the idle simulator may wake it again. */
export const AMBIENT_MUTE_MS = 90_000;

/** A run of the web demo that no scripted session plays: the idle simulator's agent at work. */
export type AmbientRun = StatusSnapshotEntity['running'][number];

/**
 * The web demo's idle workers (L30 §5.2): agents the fixtures mark as busy, and idle ones the
 * activity simulator wakes, show up as running in `status.watch` the way they did before the
 * Core served runs, so the demo status bar is as lively as it was. They are rows of the mock
 * Core only (never on a desktop build, where only real runs count): they have an id `runs.stop`
 * and `runs.retry` understand, but no transcript.
 */
export class MockAmbient {
  /** When each agent began its current stretch of work (ms). */
  private readonly since = new Map<string, number>();
  private readonly mutedUntil = new Map<string, number>();
  private seen = false;
  private signature = '';

  constructor(
    private readonly deps: {
      kernel: MockKernel;
      state: MockState;
      live: MockLive;
      runs: MockRuns;
    },
  ) {
    // Tell the status stream when the set of busy agents changes (it recomputes on a change).
    this.deps.live.subscribe(() => this.refresh());
  }

  /** True while a stopped agent rests: the idle simulator leaves it alone. */
  muted(agentId: string): boolean {
    const until = this.mutedUntil.get(agentId);
    if (until === undefined) return false;
    if (this.deps.kernel.now() < until) return true;
    this.mutedUntil.delete(agentId);
    return false;
  }

  /** The id of the ambient run of an agent. */
  runId(agentId: string): AmbientRun['runId'] {
    return fixtureId('run', `ambient:${agentId}`);
  }

  /** Every ambient run now, oldest first. */
  running(): AmbientRun[] {
    const { state, kernel } = this.deps;
    const now = kernel.now();
    const busy = state.agents.filter((agent) => this.isBusy(agent.id, agent.mood, agent.state));
    // The first reading dates agents busy by the data a plausible while back.
    const first = !this.seen;
    this.seen = true;
    const ids = new Set(busy.map((agent) => agent.id as string));
    for (const id of [...this.since.keys()]) if (!ids.has(id)) this.since.delete(id);
    const rows: AmbientRun[] = [];
    busy.forEach((agent, index) => {
      if (!this.since.has(agent.id))
        this.since.set(agent.id, first ? now - (index + 2) * 7 * 60_000 : now);
      const conversation = [...state.conversations.values()].find(
        (row) => row.agentIds.includes(agent.id) && row.kind === 'dm',
      );
      if (!conversation) return;
      const live = this.deps.live.get(agent.id);
      rows.push({
        agentId: agent.id,
        runId: this.runId(agent.id),
        sessionId: fixtureId('ses', `ambient:${agent.id}`),
        conversationId: conversation.id,
        startedAt: new Date(this.since.get(agent.id) ?? now).toISOString(),
        activity: live?.activity ?? {
          key: 'agent.activity.thinking',
          params: { conversation: '' },
        },
      });
    });
    return rows.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  /** Stopping an ambient run: the agent goes idle and rests for a while. True when it was one. */
  stop(runId: string): boolean {
    const agent = this.agentOf(runId);
    if (!agent) return false;
    this.mutedUntil.set(agent, this.deps.kernel.now() + AMBIENT_MUTE_MS);
    this.deps.live.set(agent, { mood: 'idle', activity: null, workingCount: 0 });
    this.refresh();
    return true;
  }

  /** The honest Undo of a stop: the agent works again. True when it was an ambient run. */
  resume(runId: string): boolean {
    const agent = this.agentOf(runId);
    if (!agent) return false;
    this.mutedUntil.delete(agent);
    this.deps.live.set(agent, { mood: 'working', activity: null, workingCount: 1 });
    this.refresh();
    return true;
  }

  private isBusy(agentId: string, storedMood: string, state: string): boolean {
    if (state === 'archived' || this.deps.runs.driven(agentId) || this.muted(agentId)) return false;
    // The sent item can be one window behind: a run that just ended would look like a worker.
    return BUSY.has(this.deps.live.mood(agentId) ?? storedMood);
  }

  private agentOf(runId: string): string | undefined {
    return this.deps.state.agents.find((agent) => this.runId(agent.id) === runId)?.id;
  }

  /** Emits a status change when who is busy changed. */
  private refresh(): void {
    const signature = this.running()
      .map((row) => row.agentId)
      .join(',');
    if (signature === this.signature) return;
    this.signature = signature;
    this.deps.kernel.change('status', null);
  }
}
