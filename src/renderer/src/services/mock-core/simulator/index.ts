import { agents as fixtureAgents } from '../../../mocks/agents';
import { fixtureId, type MockKernel } from '../kernel';
import type { MockSeedName } from '../seed';
import type { MockState } from '../state';
import { createActivityEngine, seededRandom, type ActivityEngine, type SimAgent } from './activity';
import { MockAmbient } from './ambient';
import { MockApprovals } from './approvals';
import { MockLive } from './live';
import { MockMachine } from './machine';
import { MockMirrors } from './mirrors';
import { MockRuns } from './runs';
import { MockSessions } from './sessions';
import { MockStatus } from './status';
import { MockUsage } from './usage';
import { MockLimits } from '../usage/plans';
import { createFacts, type Facts } from '../usage/sessions';

export { ACTIVITY_SCRIPT, createActivityEngine, seededRandom } from './activity';
export { LIVE_COALESCE_MS } from './live';
export { SETTLE_MS, THINK_MS, TOKEN_MS, TOOL_STEP_MS } from './playback';
export { MOCK_RUN_SCRIPTS, type RunScript } from './scripts';
export { isTerminal, QUEUE_MAX } from './runs';
export type { ConversationLog } from './sessions';

export interface SimulatorOptions {
  kernel: MockKernel;
  state: MockState;
  seed: MockSeedName;
  /** `?live=off` freezes the idle simulator; scripted runs still play (L30 §5.2). */
  live: boolean;
  version: string;
  instance: number;
}

/**
 * The simulator of the web build, inside the mock Core (L30 §5.2): sessions, scripted runs,
 * approvals, today's usage, the status snapshot and the `agents.live` items, plus the idle
 * activity loop that keeps a seeded workspace visibly busy.
 */
export class MockSimulator {
  readonly sessions: MockSessions;
  readonly live: MockLive;
  readonly approvals: MockApprovals;
  readonly usage: MockUsage;
  readonly runs: MockRuns;
  readonly mirrors: MockMirrors;
  readonly ambient: MockAmbient;
  readonly machine: MockMachine;
  readonly status: MockStatus;
  readonly limits: MockLimits;
  /** What the engine knows about the sessions of the ledger. */
  readonly facts: Facts;
  private engine: ActivityEngine | undefined;

  constructor(private readonly options: SimulatorOptions) {
    const { kernel, state } = options;
    this.sessions = new MockSessions(kernel, state);
    this.live = new MockLive(kernel.timers);
    this.approvals = new MockApprovals(kernel, state.policy);
    this.approvals.seed(state.inbox.approvals);
    this.usage = new MockUsage(state, kernel, options.seed);
    this.limits = new MockLimits(state);
    this.facts = createFacts(state, this.sessions, () => this.usage.sessions());
    this.machine = new MockMachine(kernel, options.seed !== 'empty');
    this.runs = new MockRuns({
      kernel,
      state,
      sessions: this.sessions,
      approvals: this.approvals,
      live: this.live,
      usage: this.usage,
    });
    this.mirrors = new MockMirrors({ kernel, state, sessions: this.sessions, runs: this.runs });
    this.ambient = new MockAmbient({ kernel, state, live: this.live, runs: this.runs });
    this.status = new MockStatus({
      kernel,
      runs: this.runs,
      approvals: this.approvals,
      ambient: this.ambient,
      usage: this.usage,
      state,
      machine: this.machine,
      version: options.version,
    });
  }

  /** Starts the idle activity loop (`?live=on` only). */
  start(): void {
    if (!this.options.live || this.engine) return;
    this.engine = createActivityEngine({
      agents: () => this.simAgents(),
      port: {
        set: (agentId, live) => this.live.set(agentId, live),
        driven: (agentId) => this.runs.driven(agentId) || this.ambient.muted(agentId),
      },
      timers: this.options.kernel.timers,
      random: seededRandom(this.options.instance),
    });
    this.engine.start();
  }

  /** The window went hidden or came back (`status.setVisibility`). */
  setHidden(hidden: boolean): void {
    this.engine?.setHidden(hidden);
  }

  dispose(): void {
    this.engine?.stop();
    this.approvals.dispose();
    this.options.state.memoryProposals.clear();
    this.runs.dispose();
    this.live.dispose();
  }

  private simAgents(): SimAgent[] {
    const slugs = new Map(fixtureAgents.map((agent) => [fixtureId('agt', agent.id), agent.id]));
    const conversations = [...this.options.state.conversations.values()];
    return this.options.state.agents
      .filter((agent) => agent.state !== 'archived')
      .map((agent) => ({
        id: agent.id,
        slug: slugs.get(agent.id) ?? agent.id,
        mood: agent.mood,
        conversation:
          conversations.find((row) => row.agentIds.includes(agent.id))?.title ?? agent.name,
      }));
  }
}
