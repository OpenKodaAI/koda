import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import type { MockKernel } from '../kernel';
import type { MockState } from '../state';
import { heldTasks } from '../inbox/pushes';
import type { MockAmbient } from './ambient';
import type { MockApprovals } from './approvals';
import type { MockMachine } from './machine';
import type { MockRuns } from './runs';
import type { MockUsage } from './usage';

export interface StatusDeps {
  kernel: MockKernel;
  state: MockState;
  runs: MockRuns;
  approvals: MockApprovals;
  ambient: MockAmbient;
  usage: MockUsage;
  machine: MockMachine;
  version: string;
}
export interface StatusFocus {
  conversationId?: string | undefined;
  worktreeId?: string | undefined;
}
/** What the Core knows about one window of a client (L22 §3.2). */
export interface StatusWindow {
  visible: boolean;
  /** Its memory popover is open. */
  detail: boolean;
  focus: StatusFocus;
  wake?: () => void;
}

const usd = (micro: number | null) => (micro === null ? null : micro / 1_000_000);
const RANK = { reported: 0, stale: 1, unknown: 2 } as const;

/**
 * `status.snapshot` of the mock Core (L22 §3.1): every field comes from the part of the mock that
 * owns it.
 */
export class MockStatus {
  private readonly windows = new Map<string, StatusWindow>();

  constructor(private readonly deps: StatusDeps) {}

  window(id: string): StatusWindow {
    let found = this.windows.get(id);
    if (!found) this.windows.set(id, (found = { visible: true, detail: false, focus: {} }));
    return found;
  }

  /** The branch and the checks of the worktree on screen (L22 §5.2). */
  private code({ conversationId, worktreeId }: StatusFocus) {
    const { state } = this.deps;
    const id =
      worktreeId ?? (conversationId && state.conversations.get(conversationId)?.worktreeId);
    if (!id) return {};
    for (const repo of state.code.repos.values()) {
      const tree = repo.worktrees.find((row) => row.id === id);
      // A folder without Git is on no branch.
      if (tree && repo.git !== false)
        return {
          worktreeId: tree.id,
          branch: tree.branch,
          ...(tree.checks ? { ci: tree.checks } : {}),
        };
    }
    return {};
  }

  /** One chip for each connection with a subscription login (L22 §5.5). */
  private chips(): StatusSnapshotEntity['usage'] {
    const { providers } = this.deps.state;
    const now = this.deps.kernel.now();
    return providers.connections
      .flatMap((connection): StatusSnapshotEntity['usage'] => {
        const own = providers.credentialsOf(connection.id);
        if (!own.some((row) => row.kind === 'cli')) return [];
        const main = own.find((row) => row.id === connection.defaultCredentialId);
        const known = connection.usage.filter((window) => window.used !== null);
        return [
          {
            providerId: connection.id,
            brand: connection.brand,
            name: connection.name,
            ...(main?.kind === 'cli' && main.plan ? { plan: main.plan.name } : {}),
            state:
              known.length === 0
                ? 'unknown'
                : known.some((window) => !window.stale)
                  ? 'reported'
                  : 'stale',
            windows:
              known.length === 0
                ? []
                : connection.usage.slice(0, 8).map((window) => ({
                    id: window.id,
                    label: window.label,
                    used: window.used,
                    resetsAt:
                      window.resetsInSeconds === null
                        ? null
                        : new Date(
                            this.deps.kernel.startedAt + window.resetsInSeconds * 1_000,
                          ).toISOString(),
                    observedAt: window.observedAt ?? new Date(now).toISOString(),
                  })),
          },
        ];
      })
      .sort((a, b) => RANK[a.state] - RANK[b.state]);
  }

  snapshot(focus: StatusFocus = {}): StatusSnapshotEntity {
    const { state, runs, approvals, ambient, usage, machine, version } = this.deps;
    const active = runs.active().filter((run) => run.state !== 'queued' && run.startedAt);
    const real = active.map((run) => ({
      agentId: run.agentId,
      runId: run.id,
      sessionId: run.sessionId,
      conversationId: run.conversationId,
      startedAt: run.startedAt ?? run.queuedAt,
      activity: { key: 'agent.activity.tool', params: { tool: run.runtime } },
    }));
    // The web demo's idle workers count too, as the agents of the old simulator did.
    const running = [...real, ...ambient.running()];
    const today = usage.today();
    const visible = approvals.visible(active).length;
    const hosts = state.hosts.code();
    const remote = state.remote.snapshot();
    return {
      runningAgents: new Set(running.map((row) => row.agentId)).size,
      running,
      needsYou: visible + heldTasks(state.work).length,
      todayTokens: today.tokens,
      todayCostUsd: usd(today.billedMicro),
      todayEquivalentUsd: usd(today.equivalentMicro),
      today: {
        inputTokens: today.inputTokens,
        outputTokens: today.outputTokens,
        cachedTokens: today.cachedTokens,
        requests: today.requests,
        cliTurns: today.cliTurns,
        unpricedRequests: today.unpricedRequests,
        estimatedRequests: today.estimatedRequests,
        topModels: today.topModels.map((row) => ({
          modelId: row.modelId,
          label: row.label,
          tokens: row.tokens,
          billedUsd: usd(row.billedMicro),
          equivalentUsd: usd(row.equivalentMicro),
          share: row.share,
        })),
      },
      ...this.code(focus),
      terminals: state.code.terminals.list().filter((row) => row.state === 'running').length,
      ports: machine.ports(),
      ...machine.sample(),
      ...machine.sync(),
      hostsOnline: hosts.filter((host) => host.status === 'online').length,
      hostsTotal: hosts.length,
      usage: this.chips(),
      notificationsUnread: visible,
      guardrails: {
        killSwitch: runs.killSwitch ? 'engaged' : 'off',
        sandbox: null,
        owedOnHosts: state.installs.waiting(),
      },
      autonomousHosts: state.installs.standing(),
      ...(remote ? { remote } : {}),
      version,
    };
  }
}
