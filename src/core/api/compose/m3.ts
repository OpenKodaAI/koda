import { blockTarget } from '../../artifacts';
import type { MainToCoreMessage } from '@koda/contracts/host-bridge';
import type { ProjectAccess } from '../../code';
import type { ContextModule } from '../../context';
import { familyOfBrand } from '../../context';
import { KodaError } from '../../kernel';
import type { CatalogueModule } from '../../catalogue';
import type { EngineRuns, RunAgent } from '../../engine';
import type {
  ApprovalCalls,
  GuardrailsPolicy,
  PolicyEnvironment,
  KillSwitchService,
  ToolClassesSource,
} from '../../guardrails';
import type { EgressApprovals } from '../../egress-proxy';
import type { Providers } from '../../providers';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import { renderTargets, type ToolsModule } from '../../tools';
import type { CoveredSigning } from './covered';
import { createApprovalBlocks, type ApprovalBlocks } from './approval-blocks';
import { buildGuardrails, machineDenylist, type GuardrailsDeps } from './guardrails';
import { storageQuotaOf } from './guardrails-storage';
import { buildSafety, type SafetyArea, type SafetyDeps } from './guardrails-safety';
import { interimCalls } from './safety-adapters';
import { late, type Late } from './late';
import { egressPolicyOf, messageLookupOf } from './m3-wiring';
import { buildProcesses, sandboxFacade, type ProcessesArea } from './processes';
import { trackFileChanges } from './taint-writes';
import { shellTaintOf } from './sandboxed-spawner';
import type { HostSandboxStatus } from '../../sandbox';
import { streamingSpawnerOf } from './streaming-spawner';
import { createTools } from './tools';
import { buildToolInputs, type ReplyThere, type ToolInputsModule } from './tools-ui';
import { callCostOf } from './usage';
import type { Spend } from '../../usage';
import type { Activity } from '@koda/contracts/host-bridge';
import type { Kernel } from './types';

/**
 * Steps 4 to 6 of the M3 breakdown §2.5 with every wave-1 port real (M3 integration): processes and
 * sandbox (P), tools (T, U), guardrails policy (G) and safety (A), each reading the others late
 * where the construction order puts the owner after the consumer. The runner (N, wave 2) builds
 * the tool pipeline and the context assembler from what this returns.
 */
export interface M3Area {
  procs: ProcessesArea;
  egress: ReturnType<typeof egressPolicyOf>;
  tools: ToolsModule;
  toolInputs: ToolInputsModule;
  guardrails: ReturnType<typeof buildGuardrails>;
  safety: SafetyArea;
  sandbox: ReturnType<typeof sandboxFacade>;
  /** P's spawner as T's workspace consumes it (for the runner's scopes). */
  streamingSpawner: ReturnType<typeof streamingSpawnerOf>;
  /** S's messages as U's `react` tool consumes them (for the runner's tool set). */
  messages: ReturnType<typeof messageLookupOf>;
  /** Set at step 9 by the run driver (N): the call side of approvals, in-flight work, egress. */
  runner: {
    calls: Late<ApprovalCalls>;
    abortAll: Late<() => void>;
    egress: Late<EgressApprovals>;
    /** The decision blocks of approvals: the runner attaches its driver's message side. */
    blocks: ApprovalBlocks;
  };
  /** Main → Core `shortcut.fired` / `tray.action` (kill switch); true when handled. */
  hostMessage(message: MainToCoreMessage): boolean;
  close(): void;
}

const NO_HOSTS: HostSandboxStatus = { status: () => null, reasonKey: () => null, ids: () => [] };

export function buildM3(
  k: Kernel,
  deps: {
    dynamic?: Parameters<typeof createTools>[1]['dynamic'];
    offered?: Parameters<typeof createTools>[1]['offered'];
    divert?: Parameters<typeof createTools>[1]['divert'];
    shellEnv?: Parameters<typeof createTools>[1]['shellEnv'];
    sessionTarget?: ProjectAccess['sessionTarget'];
    hosts?: GuardrailsDeps['hosts'];
    hostSandboxes?: HostSandboxStatus;
    modes: GuardrailsDeps['modes'];
    runtimeEnforcement?: NonNullable<PolicyEnvironment['runtimeEnforcement']>;
    secrets: Secrets;
    signing: CoveredSigning;
    storage: Storage;
    catalogue: CatalogueModule;
    providers: Late<Providers>;
    onResolved: SafetyDeps['onResolved'];
    clickedByPerson: SafetyDeps['clickedByPerson'];
    remoteCalls: NonNullable<SafetyDeps['remoteCalls']>;
    engineRuns: Late<EngineRuns>;
    /** L's `Spend` (L21 §5.4) for A's budgets and the run table's counts for the tray. */
    spend: Spend;
    /** M10: the amounts of a run that came from a desktop, or what this desktop gave to hosts. */
    caps?: Pick<SafetyDeps, 'capsOf' | 'committed' | 'linkedApprovals'>;
    activity: () => Activity;
    /** The questions of agents on hosts (L24b §3.2). */
    replyThere?: ReplyThere;
  },
): M3Area {
  const { secrets, signing } = deps;
  const hostSandboxes = deps.hostSandboxes ?? NO_HOSTS;
  const policyLate = late<GuardrailsPolicy>('guardrails');
  const killLate = late<KillSwitchService>('kill-switch');
  const killEngaged = () => killLate.isSet() && killLate.get().isEngaged();
  const denylist = machineDenylist(k);
  // --- M3 step 9 (N): late hooks the run driver sets; until then the wave-1 interim behaviour. ---
  const runner = {
    calls: late<ApprovalCalls>('runner calls'),
    abortAll: late<() => void>('runner abort'),
    egress: late<EgressApprovals>('runner egress'),
    blocks: createApprovalBlocks(k),
  };
  const interim = interimCalls(k);
  const calls: ApprovalCalls = {
    info: (id) => (runner.calls.isSet() ? runner.calls.get() : interim).info(id),
    settle: (id, outcome, tx) =>
      (runner.calls.isSet() ? runner.calls.get() : interim).settle(id, outcome, tx),
    resolveUnknown: (id, resolution, tx) =>
      (runner.calls.isSet() ? runner.calls.get() : interim).resolveUnknown(id, resolution, tx),
    decideAgain: (id) => (runner.calls.isSet() ? runner.calls.get() : interim).decideAgain(id),
  };
  // --- end step 9 hooks ---
  // 4. processes and sandbox (P): G's egress lists and denylist, A's egress approval (late).
  const egress = egressPolicyOf(k, policyLate, killEngaged, (id) =>
    deps.engineRuns.get().ctx.git?.network(id),
  );
  const procs: ProcessesArea = buildProcesses(k, {
    review: (runId, count, tx) =>
      safety.approvals.raise(
        {
          kind: 'instructions.write',
          postCommand: true,
          runId,
          stepId: null,
          details: {
            rows: [{ labelKey: 'guardrails.detail.reviewFiles', value: String(count) }],
            external: false,
            global: false,
          },
          options: ['allow-once', 'deny'],
          reasonCodes: ['persistent_instructions'],
          toolName: 'shell',
        },
        tx,
      ).approvalId,
    signing,
    effective: (row) => secrets.rowMac.reader.effective('unsandboxed_targets', row),
    absent: (row) => secrets.rowMac.reader.absent('unsandboxed_targets', row),
    denylist,
    egressPolicy: egress,
    // A's `egress` approval through the runner's step (N, step 9); refused until it is wired.
    egressApprovals: {
      raise: (input) => {
        if (runner.egress.isSet()) runner.egress.get().raise(input);
      },
    },
    shellTaint: shellTaintOf(k, policyLate),
    hosts: hostSandboxes,
    ...(k.overrides.egressDialer ? { dialer: k.overrides.egressDialer } : {}),
    changedFiles: (runId, paths) => trackFileChanges(k, guardrails, runId, paths),
  });
  // 5. tools (T) and U's agent inputs; S's session log is set on `toolInputs` at step 8.
  const tools = createTools(k, {
    secrets,
    storage: deps.storage,
    signing,
    ...(deps.dynamic ? { dynamic: deps.dynamic } : {}),
    ...(deps.offered ? { offered: deps.offered } : {}),
    ...(deps.divert ? { divert: deps.divert } : {}),
    ...(deps.shellEnv ? { shellEnv: deps.shellEnv } : {}),
  });
  const toolInputs = buildToolInputs(k, secrets.agentForms, deps.replyThere);
  const toolClasses: ToolClassesSource = {
    lookup(name, owner, appServerId) {
      const spec = tools.registry.spec(name);
      if (!spec) {
        const live = tools.registry.dynamic(
          name,
          owner
            ? {
                agentId: owner.agentId,
                sessionId: owner.sessionId,
                ...(owner.runId ? { runId: owner.runId } : {}),
                ...(appServerId ? { appServerId } : {}),
              }
            : undefined,
        );
        return live
          ? {
              classes: live.effectiveClasses,
              dynamicClasses: false,
              ...(live.integration ? { integration: live.integration } : {}),
            }
          : null;
      }
      const dynamic = typeof spec.classes === 'function';
      return {
        classes: dynamic ? (spec.listedClasses ?? []) : (spec.classes as never),
        dynamicClasses: dynamic,
        ...(spec.integration ? { integration: spec.integration } : {}),
        // For calls decided without T's prepared facts (an approval retry; adv-m3 #4).
        persistence: spec.persistence ?? null,
        ...(spec.about
          ? { about: (args) => spec.about?.(args, owner?.agentId ?? null) ?? [] }
          : {}),
        fileTool: spec.group === 'files',
        computer: spec.group === 'browser' || spec.group === 'computer',
        ...(spec.name === 'render_block'
          ? {
              readTargets: (input: unknown) =>
                renderTargets(input, (id) =>
                  owner ? blockTarget(k.db, owner, id)?.path : undefined,
                ),
            }
          : {}),
      };
    },
  };
  // 6. guardrails (G): kill switch (A), sandbox (P) and integrity (M) read late.
  const guardrails = buildGuardrails(k, {
    ...(deps.sessionTarget ? { sessionTarget: deps.sessionTarget } : {}),
    ...(deps.hosts ? { hosts: deps.hosts } : {}),
    secrets,
    signing,
    denylist,
    tools: toolClasses,
    modes: deps.modes,
    env: {
      ...(deps.runtimeEnforcement ? { runtimeEnforcement: deps.runtimeEnforcement } : {}),
      killEngaged,
      sandbox(hostId) {
        const target = hostId ?? 'local';
        const status = target === 'local' ? procs.sandbox.status() : hostSandboxes.status(target);
        const row = procs.targets.get(target);
        return {
          // A host without any mechanism is told apart from one whose mechanism fails (§5.10).
          required: target === 'local' ? process.platform !== 'win32' : status !== 'unsandboxed',
          active: status === 'active',
          allowUnsandboxed: row.allowUnsandboxed,
          // §5.10: the cap keys on the acknowledgement, not on the switch (adv-m3 #5).
          acknowledged: row.acknowledged,
        };
      },
      integrityCapped: () => secrets.rowMac.reader.capAtAsk(),
      storageFull: storageQuotaOf(k, deps.storage.accounting),
    },
  });
  policyLate.set(guardrails.policy);
  // 6. safety (A): approvals, budgets, limits and the kill switch.
  const safety = buildSafety(k, {
    onResolved: deps.onResolved,
    clickedByPerson: deps.clickedByPerson,
    remoteCalls: deps.remoteCalls,
    measured: (id) => deps.storage.accounting.ensureMeasured(id),
    signing,
    policy: guardrails.policy,
    engineRuns: deps.engineRuns,
    blocks: runner.blocks,
    sandboxRows: () => procs.targets.rows(),
    integrity: {
      state: () => {
        const view = secrets.rowMac.integrity.view();
        return {
          reviewPending: view.reviewPending,
          resets: view.resets,
          anchorUnconfirmed: view.anchorUnconfirmed,
        };
      },
    },
    cost: callCostOf(deps.catalogue, deps.providers, () => k.clock.now()),
    calls,
    // T's background jobs and the runner's model and tool calls (N) are the in-flight work.
    inFlight: {
      abortAll: () => {
        tools.jobs.killAll();
        if (runner.abortAll.isSet()) runner.abortAll.get()();
      },
    },
    bridge: k.ports.hostBridge,
    spend: deps.spend,
    ...deps.caps,
    activity: deps.activity,
  });
  killLate.set(safety.killSwitch);
  // L03 §5.14 item 1, L09 AC 67: an engagement recorded while locked is signed at unlock.
  const offUnlock = secrets.vault.onUnlocked(() => {
    safety.killSwitch.onVaultUnlocked().catch((error: unknown) => {
      k.logger.warn('kill switch not signed at unlock', { error });
    });
  });
  return {
    procs,
    egress,
    tools,
    toolInputs,
    guardrails,
    safety,
    sandbox: sandboxFacade({
      feed: k.feed,
      targets: procs.targets,
      state: () => safety.killSwitch.state(),
    }),
    streamingSpawner: streamingSpawnerOf(procs.processes.spawner, process.platform),
    messages: messageLookupOf(k),
    runner,
    hostMessage: (message) => safety.host?.handle(message) ?? false,
    close() {
      offUnlock();
      safety.stop();
      guardrails.policy.stop();
      void procs.close();
    },
  };
}

/** X's `sessions.send` size check (L07 AC 26) for one addressed agent's model. */
export function messageFitsOf(
  k: Pick<Kernel, 'db'>,
  context: ContextModule,
  providers: Late<Providers>,
): (text: string, agent: RunAgent) => void {
  const maxOutput = k.db.conn.prepare('select max_output_tokens from agents where id = ?').pluck();
  return (text, agent) => {
    // L10 AC 21 (N): an agent with no reachable model cannot be sent to.
    if (!agent.modelId) throw new KodaError('agent.no_model', { params: { id: agent.id } });
    const directory = providers.get().directory;
    const model = directory.model(agent.modelId);
    const connection = model && directory.connection(model.connectionId);
    // L04 AC 40: the scheduler holds the chat until a default is selected. A pin can still run.
    const choosingDefault =
      connection?.defaultCredentialId === null && directory.credentials(connection.id).length > 0;
    if (
      !model?.available ||
      !connection?.enabled ||
      (connection.status !== 'connected' && !choosingDefault)
    )
      throw new KodaError('agent.no_model', { params: { id: agent.id } });
    const brand = directory.connection(model.connectionId)?.brand;
    context.accounting.assertMessageFits(
      text,
      {
        profile: model.profile,
        agentMaxOutputTokens: (maxOutput.get(agent.id) as number | null | undefined) ?? null,
      },
      brand ? { slug: model.slug, family: familyOfBrand(brand) } : undefined,
    );
  };
}
