import type { EngineRuns } from '../../engine';
import type { ApprovalsService, BudgetsService, KillSwitchService, CapsOf } from '../../guardrails';
import { createFillStore, type FillStore } from '../../host-side/computer';
import { createLinkState } from '../../host-side/link';
import {
  createGivenCaps,
  createHostRunServices,
  type HostRunServices,
  type RunSnapshot,
} from '../../host-side/runs';
import { KodaError } from '../../kernel';
import type { LaunchManager } from '../../mcp';
import type { ModelPolicyModule } from '../../model-policy';
import type { DesktopServer } from '../../provider-net';
import type { ProviderNet } from '../../providers';
import type { Secrets } from '../../secrets';
import type { SkillsModule } from '../../skills';
import type { Storage } from '../../storage';
import type { AgentInputsService, AvailabilityCtx, DynamicToolSource } from '../../tools';
import { createOutgoingUsage } from '../../usage';
import type { HostPrograms } from './m10-host-logins';
import { hostLimits } from './m10-limits';
import { hostModelPolicy } from './m10-host-chain';
import { hostSnapshot, type HostCheckouts, type HostTools } from './m10-host-snapshot';
import { toolsOfRuns } from './m10-host-tools';
import { serversOfDesktop } from './m10-local-models';
import { createMcpLocks } from './m5-storage';
import { late } from './late';
import type { Kernel } from './types';

/**
 * What the Core of a host does otherwise than the one of a desktop (L24b §2.7, §5.15). It works
 * only for its desktop, with what the desktop sends. A desktop has none of this.
 */
export interface ServedByHost {
  policy(module: ModelPolicyModule): ModelPolicyModule;
  /** Only the tools that the bundle of the run names (L24b §5.15). */
  offered(name: string, ctx: AvailabilityCtx): boolean;
  /** The same for the tools of MCP servers and integrations. */
  given(source: DynamicToolSource): DynamicToolSource;
  /** The variables of this host, for the shell of a run (L24b §5.5). */
  shellEnv(runId: string): Record<string, string>;
  capsOf: CapsOf;
  approvals: { onChanged(approvalId: string): void; runScoped: true };
  onQueued: HostRunServices['onQueued'];
  onLogged: HostRunServices['onLogged'];
  onFinished(runId: string): void;
  /** The way to a model server of the desktop. */
  desktopServer: DesktopServer;
  /** Says whether the desktop is there, once somebody listens for it. */
  linkedBy(link: { linked(): boolean; linkedAt(): number | undefined }): void;
  linkedAt(): number | undefined;
  /** What came for a field of a page here, until its call takes it (L23 §5.11). */
  fills: FillStore;
  serve(deps: {
    engine: EngineRuns;
    net: Pick<ProviderNet, 'probe'>;
    storage: Storage;
    secrets: Secrets;
    skills: Pick<SkillsModule, 'refresh'>;
    checkouts: HostCheckouts;
    programs(): HostPrograms;
    connections: {
      carried: Pick<HostTools, 'catalogue' | 'inventory'> & { launcher: LaunchManager };
    };
    safety: {
      budgets: Pick<BudgetsService, 'raised'>;
      approvals: Pick<ApprovalsService, 'get' | 'answerForwarded' | 'retry' | 'continueWithout'>;
      killSwitch: Pick<KillSwitchService, 'isEngaged' | 'subscribe'>;
    };
    questions: Pick<AgentInputsService, 'answer' | 'isAnswer'>;
    /** The desktop changed what this host may spend by itself. */
  }): HostRunServices & { snapshot: RunSnapshot; moreToSpend(): void };
}

export function servedByHost(k: Kernel): ServedByHost | undefined {
  if (k.config.hostNamespace === undefined) return undefined;
  const services = late<HostRunServices>('runs of the desktop');
  const lent = late<Secrets['store']>('lent keys');
  const servers = late<LaunchManager>('servers of the runs');
  const tools = toolsOfRuns(k);
  const limits = hostLimits(k, createGivenCaps(k.db).of);
  let link: Parameters<ServedByHost['linkedBy']>[0] | undefined;
  const fills = createFillStore(k);
  k.bus.on('core.stopping', () => fills.close());

  return {
    fills,
    policy: (module) => hostModelPolicy(k.db, module),
    offered: (name, { runId }) => runId === undefined || tools.has(name, runId),
    given: (source) => tools.given(source),
    shellEnv: (runId) => tools.env(runId, lent.get()),
    capsOf: limits.capsOf,
    approvals: { onChanged: (id) => services.get().onApproval(id), runScoped: true },
    onQueued: (tx, runId) => services.get().onQueued(tx, runId),
    onLogged: (sessionId) => services.get().onLogged(sessionId),
    onFinished(runId) {
      services.get().onFinished(runId);
      tools.finished(runId, servers.get());
    },
    desktopServer: serversOfDesktop(k, () => link?.linked() ?? false),
    linkedAt: () => link?.linkedAt(),
    linkedBy(live) {
      link = live;
    },
    serve({ engine, net, storage, secrets, skills, checkouts, programs, ...deps }) {
      const { safety, questions, connections } = deps;
      const { held } = secrets;
      if (!held) throw new KodaError('core.internal', { detail: 'a host without lent keys' });
      const { blobs } = storage;
      const { catalogue, inventory, launcher } = connections.carried;
      lent.set(secrets.store);
      servers.set(launcher);
      k.bus.on('core.stopping', () => tools.close());
      held.onLent(() => engine.scheduler.poke());
      const snapshot = hostSnapshot(k, {
        ...{ net, blobs, written: () => skills.refresh() },
        ...{ checkouts, programs, catalogue, inventory, locks: createMcpLocks(k.db, blobs) },
        replaced(ids) {
          for (const id of ids) void launcher.invalidate(id).catch(() => undefined);
        },
      });
      const state = createLinkState(k.db);
      const served = createHostRunServices({
        ...{ db: k.db, clock: k.clock, logger: k.logger.child({ module: 'host-runs' }) },
        ...{ engine, blobs, credentials: held, questions, fills },
        snapshot,
        changeSeq: () => k.feed.head(),
        killSwitch: safety.killSwitch.isEngaged,
        killSwitchHere: () => (safety.killSwitch.isEngaged() ? state.heldHere() : undefined),
        usage: createOutgoingUsage(k.db),
        budgetRaised: (runId) => safety.budgets.raised(runId),
        approvals: { ...safety.approvals, answer: safety.approvals.answerForwarded },
      });
      services.set(served);
      k.domainBus.on('usage.recorded', () => served.onSpent());
      safety.killSwitch.subscribe(served.onKillSwitch);
      return { ...served, snapshot, moreToSpend: () => limits.raised(safety.budgets) };
    },
  };
}
