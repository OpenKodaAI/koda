import type { Principal } from '@koda/contracts/principal';
import type { GuardrailsState } from '@koda/contracts/entities/guardrails';
import type { Activity } from '@koda/contracts/host-bridge';
import { OWN_RUNS_SQL, type EngineRuns } from '../../engine';
import {
  createApprovals,
  createBudgets,
  createKillSwitch,
  createKillSwitchHost,
  createLimits,
  type ApprovalsDeps,
  type ApprovalCalls,
  type ApprovalsService,
  type BudgetsDeps,
  type BudgetsService,
  type CapsOf,
  type CallCost,
  type GuardrailsPolicy,
  type InFlightWork,
  type IntegrityStates,
  type KillSwitchBridge,
  type KillSwitchHost,
  type KillSwitchService,
  type LimitsService,
} from '../../guardrails';
import { resolveZone, type Spend } from '../../usage';
import type { SafetyFacade } from '../routes/approvals';
import type { ApprovalBlocks } from './approval-blocks';
import { approvalLogOf, approvalRulesOf, approvalRunsOf, safetyCovered } from './safety-adapters';
import type { CoveredSigning } from './covered';
import type { Late } from './late';
import type { Kernel } from './types';

/**
 * Step 6 of the M3 breakdown §2.5, package A's half (L09 §4.1, §5.8, §5.12, §5.13, §5.16):
 * approvals, budgets, loop limits and the kill switch over the real ports — M's covered writes
 * (`compose/covered.ts`), G's rules, S's run transitions and session log (late: S is composed
 * after guardrails), P's sandbox rows and M's integrity block. What wave 2 owns stays explicit:
 * the tool-call side of an approval (`calls`, `inFlight`) is the runner's (N); L's `Spend` and the
 * tray's activity counts arrive through `deps`.
 */
export interface SafetyArea {
  approvals: ApprovalsService;
  budgets: BudgetsService;
  limits: LimitsService;
  killSwitch: KillSwitchService;
  facade: SafetyFacade;
  /** Main → Core `shortcut.fired` / `tray.action`; `undefined` headless. */
  host: KillSwitchHost | undefined;
  stop(): void;
}

export interface SafetyDeps {
  onResolved: NonNullable<ApprovalsDeps['onResolved']>;
  signing: CoveredSigning;
  policy: GuardrailsPolicy;
  engineRuns: Late<EngineRuns>;
  sandboxRows: () => GuardrailsState['sandbox'];
  integrity: IntegrityStates;
  cost: CallCost;
  /** The runner's (N) side of a waiting call; `interimCalls` until N lands. */
  calls: ApprovalCalls;
  inFlight: InFlightWork;
  bridge: KillSwitchBridge | undefined;
  /** The decision blocks of approvals on the agent message (L09 §5.8.2 step 2). */
  blocks?: Pick<ApprovalBlocks, 'onLine'>;
  /** M9's check of a click while an agent has the screen (L23 §5.7). */
  clickedByPerson: NonNullable<ApprovalsDeps['clickedByPerson']>;
  /** L24, which is composed later. */
  remoteCalls?: NonNullable<ApprovalsDeps['remoteCalls']>;
  /** L's `Spend` (L21 §5.4): without it budget levels stay unknown. */
  spend: Spend | undefined;
  /** On a host: the amounts that came with a run. */
  capsOf?: CapsOf;
  /** The approvals of hosts here, or of the desktop on a host (L24b §5.18). */
  linkedApprovals?: Pick<ApprovalsDeps, 'copyAnswered' | 'onChanged' | 'runScoped'> & {
    /** Undefined for an approval of this computer. */
    again?(
      approvalId: string,
      action: 'retry' | 'continueWithout',
      by: Principal,
    ): Promise<void> | undefined;
  };
  /** Settles once the folders of an agent were measured in this start (L09 §5.2 step 8). */
  measured(agentId: string): Promise<void>;
  /** What the runs on hosts may still spend (L24b §5.17). */
  committed?: NonNullable<BudgetsDeps['committed']>;
  /** L's L01 §5.5 counts for the tray. */
  activity: (() => Activity) | undefined;
}

export function buildSafety(k: Kernel, deps: SafetyDeps): SafetyArea {
  const covered = safetyCovered(deps.signing);
  const vault = { unlocked: () => deps.signing.unlocked() };
  const agentOf = k.db.conn.prepare('select agent_id from runs where id = ?').pluck();
  const limits = createLimits({
    db: k.db,
    feed: k.feed,
    clock: k.clock,
    bus: k.domainBus,
    covered,
    vault,
    // `guardrails.*` through the kernel's settings, verified by M (adv-m3 tools #2).
    read: (key) => k.settings.get(key),
    events: k.events,
    agentOf: (runId) => agentOf.get(runId) as string | undefined,
  });
  const budgets = createBudgets({
    db: k.db,
    feed: k.feed,
    events: k.events,
    clock: k.clock,
    ids: k.ids,
    logger: k.logger,
    covered,
    vault,
    cost: deps.cost,
    spend: deps.spend,
    ...(deps.capsOf ? { capsOf: deps.capsOf } : {}),
    ...(deps.committed ? { committed: deps.committed } : {}),
    verified: (id) => deps.signing.effective('budgets', id),
    missing: () => deps.signing.missing('budgets'),
    zone: {
      zone: () => {
        const value = k.settings.get('timezone');
        return resolveZone(typeof value === 'string' ? value : 'auto', k.clock.zone());
      },
    },
  });
  const killRef: { current?: KillSwitchService } = {};
  const approvals = createApprovals({
    ...deps.linkedApprovals,
    onResolved: deps.onResolved,
    clickedByPerson: deps.clickedByPerson,
    ...(deps.remoteCalls ? { remoteCalls: deps.remoteCalls } : {}),
    db: k.db,
    feed: k.feed,
    events: k.events,
    clock: k.clock,
    ids: k.ids,
    logger: k.logger,
    runs: approvalRunsOf(k, deps.engineRuns),
    calls: deps.calls,
    rules: approvalRulesOf(deps.policy),
    log: approvalLogOf(deps.engineRuns, deps.blocks),
    vault,
    kill: { isEngaged: () => killRef.current?.isEngaged() ?? false },
    budgets,
    limits: limits.get,
  });
  const killSwitch = createKillSwitch({
    db: k.db,
    feed: k.feed,
    events: k.events,
    clock: k.clock,
    logger: k.logger,
    covered,
    vault,
    runs: {
      pauseAll(tx) {
        // The run of a host is its Core's: that hears of the switch over its link (L24b §5.26).
        const ids = tx.conn
          .prepare(
            `select r.id from runs r where ${OWN_RUNS_SQL} and r.status in
               ('queued', 'held', 'running', 'waiting_approval', 'waiting_input')`,
          )
          .pluck()
          .all() as string[];
        const transitions = deps.engineRuns.get().transitions;
        for (const id of ids) transitions.apply(id, 'kill', 'system', {}, tx);
      },
    },
    approvals: { cancel: (scope, reason, tx) => approvals.cancel(scope, reason, tx) },
    inFlight: deps.inFlight,
    sandbox: { list: deps.sandboxRows },
    integrity: deps.integrity,
    limits: limits.get,
  });
  killRef.current = killSwitch;
  const engaged = killSwitch;
  const host = deps.bridge
    ? createKillSwitchHost({
        killSwitch: engaged,
        bridge: deps.bridge,
        logger: k.logger.child({ module: 'kill-switch' }),
        activity: deps.activity,
      })
    : undefined;
  // Budget levels move with recorded usage (§5.13); with no `Spend` they stay unknown.
  const offUsage = k.domainBus.on('usage.recorded', (event) => budgets.onUsageRecorded(event));
  const offResume = k.bus.on('power.resumed', () => budgets.resume());
  if (!k.config.safeMode) budgets.start();
  /** An expired approval of a host is tried again there, so it takes as long as the link does. */
  async function onHost(work: Promise<void>) {
    await work;
    return { value: { ok: true } as const, changeSeq: k.feed.head() };
  }
  /** The call is decided again, and a folder that nobody measured yet counts as full (R5672). */
  async function here(id: string, by: Principal) {
    const { agentId } = approvals.get(id, by);
    if (agentId) await deps.measured(agentId).catch(() => undefined);
    return approvals.retry(id, by);
  }
  const again = deps.linkedApprovals?.again;
  const facade: SafetyFacade = {
    ...{ budgets, limits, killSwitch: engaged },
    approvals: {
      ...approvals,
      retry(id, by) {
        const there = again?.(id, 'retry', by);
        return there ? onHost(there) : here(id, by);
      },
      continueWithout(id, by) {
        const there = again?.(id, 'continueWithout', by);
        return there ? onHost(there) : approvals.continueWithout(id);
      },
    },
  };
  return {
    approvals,
    budgets,
    limits,
    killSwitch: engaged,
    facade,
    host,
    stop() {
      offUsage();
      offResume();
      host?.stop();
      approvals.stop();
      budgets.stop();
    },
  };
}
