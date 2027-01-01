import {
  blockTarget,
  type ArtifactsModule,
  type BlockOwner,
  type BlockTarget,
} from '../../artifacts';
import { createHash, randomBytes } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { GuardrailsPolicy } from '../../guardrails';
import {
  askUserTool,
  defineTool,
  reactTool,
  requestDecisionTool,
  updatePlanTool,
  type AnyToolSpec,
  type NativeToolSpec,
  type ToolCtx,
  type ToolScope,
  type ToolScopes,
  type ToolArgsSealer,
  type ToolsModule,
} from '../../tools';
import type { Secrets } from '../../secrets';
import type { BlockHandle } from '../../tools';

/** U's call context (`tools/ui/spec.ts`), shadowed by T's `ToolCtx` in the module index. */
type UiToolCtx = Parameters<NativeToolSpec<unknown, unknown>['execute']>[1];
import { KodaError } from '../../kernel';
import { createLocalWorkspace, isWithin, rootsGuard, type Workspace } from '../../workspace';
import type { M3Area } from './m3';
import { hostToolScope, type HostRuns } from './m10-tool-scope';
import { sessionLogSink } from './m3-wiring';
import type { Late } from './late';
import { createOutputFolders } from './output-folder';
import type { EngineRuns } from '../../engine';
import type { Kernel } from './types';
import type { Storage } from '../../storage';
import { toolCheckpointsOf } from './runner-checkpoints';
import { inputRunsOf } from './runner-inputs';

/**
 * The tool side of the run driver (M3 breakdown §2.5 step 9): the run scopes T's pipeline reads
 * (working root, run temp dir, a `LocalWorkspace` over P's spawner and G's denylist), and U's UI
 * tools registered in T's registry with the call context only the runner can give them (root run,
 * conversation, `unattended`, taint, blocks in the run's current message).
 */

/** Crypto-backed `RandomSource` for envelope ids and temp names (L08 AC 5: fresh per call). */
export const cryptoRandom = () => randomBytes(4).readUInt32BE(0) / 0x1_0000_0000;

/**
 * M's sealing of a call's exact args for replay (L08 §5.6 "Replay", L03 §5.1 "Bound values";
 * adv-m3 round 2 tools N7): vault-encrypted and bound to the step id.
 */
export function argsSealerOf(secrets: Pick<Secrets, 'bound'>): ToolArgsSealer {
  const PURPOSE = 'tool-call-args';
  return {
    seal(stepId, exactJson) {
      const sealed = secrets.bound.seal(PURPOSE, stepId, exactJson);
      return sealed === null ? null : { keyId: sealed.keyId, sealed: sealed.packed };
    },
    open(stepId, sealed) {
      const opened = secrets.bound.open(PURPOSE, stepId, {
        keyId: sealed.keyId,
        packed: sealed.sealed,
      });
      return opened.kind === 'ok' ? { kind: 'ok', json: opened.value } : opened;
    },
  };
}

/**
 * The scope guard of a run's workspace: on macOS and Windows paths compare case-insensitively, so a
 * denylisted path spelled in another case inside a root is still matched (adv-m3 tools #21; as
 * `compose/guardrails.ts` configures G).
 */
export function scopeGuard(
  roots: { readRoots: string[]; writeRoots: string[]; denylist: string[] },
  platform: string,
) {
  return rootsGuard({ ...roots, caseInsensitive: platform !== 'linux' });
}

export function toolScopesOf(
  k: Kernel,
  deps: {
    m3: M3Area;
    accounting: Storage['accounting'];
    artifacts: Pick<ArtifactsModule, 'blockSource'>;
    /** S's preimage checkpoints and L02's blobs (absent: no checkpoints are recorded). */
    checkpoints?: { store: EngineRuns['checkpoints']; storage: Pick<Storage, 'blobs'> };
    /** The hosts of the user, for a run that works on one. */
    hosts?: (() => HostRuns) | undefined;
  },
): ToolScopes {
  let n = 0;
  const folders = createOutputFolders(k);
  const hostOf = k.db.conn.prepare('select host_id from runs where id = ?').pluck();

  /** What a scope has on every computer. */
  function common(owner: BlockOwner & { runId: string }, workspace: Workspace) {
    const cp = deps.checkpoints;
    const chosen = new Map<string, BlockTarget>();
    return {
      leavesOut: () => deps.m3.guardrails.leavesOut(owner.runId),
      ...(cp ? { checkpoints: toolCheckpointsOf(k, { ...cp, workspace }) } : {}),
      renderArtifact: {
        select(id: string) {
          const target = blockTarget(k.db, owner, id);
          if (target) chosen.set(id, target);
          return target?.path;
        },
        async read(id: string, limit?: number) {
          const target = chosen.get(id);
          if (!target) throw new KodaError('tool.invalid_block');
          return deps.artifacts.blockSource(owner, target, limit);
        },
      },
    };
  }

  return {
    async forRun(runId, sessionId, agentId, signal) {
      const run = { runId, agentId, sessionId };
      const hostId = hostOf.get(runId) as string | null | undefined;
      if (hostId) {
        if (!deps.hosts) throw new KodaError('host.not_found');
        const { guardrails } = deps.m3;
        const place = await hostToolScope(deps.hosts(), guardrails, { ...run, hostId }, signal);
        return { ...place, ...common({ ...run, outputDir: '' }, place.workspace) };
      }
      // A missing projection denies output growth. A failed recount must still permit reads.
      await deps.accounting.ensureMeasured(agentId).catch(() => undefined);
      const scope = deps.m3.guardrails.scope(runId, sessionId, agentId);
      if (!scope) throw new KodaError('db.conflict');
      const root = scope.cwd;
      const tempDir = k.runTemp.open(runId);
      if (!scope.worktreeId) folders.open(agentId, deps.m3.guardrails.outputDir(agentId), root);
      const readRoots = [...scope.read];
      const writeRoots = [...scope.write];
      // P2 (L09 §5.10): sandboxed commands are confined to the same roots as the guard; the
      // cache key also lets project removal clear a checkout's overlay.
      const spawner = deps.m3.procs.spawnerFor({
        runId,
        agentId,
        readRoots: readRoots.filter((dir) => dir !== tempDir),
        writeRoots: writeRoots.filter((dir) => dir !== tempDir),
        runTempDir: tempDir,
        cacheDir: k.runTemp.cache(
          scope.worktreeId ?? `wtr_${createHash('sha256').update(root).digest('hex').slice(0, 16)}`,
        ),
      });
      // Right after a start the probe can still be on its way, and nothing may run until then.
      await deps.m3.procs.sandbox.answered();
      const admission = deps.m3.procs.targets.admitExecute('local');
      const workspace = createLocalWorkspace({
        guard: scopeGuard(
          { readRoots, writeRoots, denylist: [...scope.denylist] },
          process.platform,
        ),
        clock: k.clock,
        token: () => `${randomBytes(4).toString('hex')}${(n += 1).toString(16)}`,
        trashDir: join(k.config.dataDir, 'trash'),
        sandbox:
          admission.kind === 'sandboxed'
            ? 'active'
            : admission.kind === 'unsandboxed'
              ? 'unsandboxed'
              : 'unavailable',
        review: deps.m3.procs.files.review,
        spawner,
      });
      return {
        ...common({ ...run, outputDir: scope.cwd }, workspace),
        workingRoot: root,
        tempDir,
        hostId: null,
        workspace,
        async resolvePath(path) {
          const real = await workspace.realpath(isAbsolute(path) ? path : join(root, path));
          return {
            real,
            inRoots: readRoots.some((dir) => isWithin(real, dir, scope.caseInsensitive)),
          };
        },
      };
    },
  };
}

/** What a U tool learns about its call that T's `ToolCtx` does not carry. */
export interface UiCallContext {
  /** The run's current agent message (the driver's). */
  messageOf(runId: string): string | null;
  /** Opens the run's agent message when none is open (a call rehydrated before its run's drive). */
  openMessage?(runId: string, agentId: string): string;
  appendBlock(messageId: string, block: MessageBlockEntity): number;
  updateBlock(messageId: string, index: number, block: MessageBlockEntity): void;
}

/** U's `NativeToolSpec` as T's registry holds it (types erased by `defineTool`). */
function adapt<I, O>(
  k: Kernel,
  spec: NativeToolSpec<I, O>,
  deps: {
    policy: GuardrailsPolicy;
    ui: UiCallContext;
    /** The run's workspace, kept for U's media lookups during the call (`render_block`). */
    workspaces?: Map<string, ToolScope>;
    /** The run's current model has provider-native search (L04 profile `webSearch`). */
    webSearch?: (runId: string) => boolean;
  },
): AnyToolSpec {
  const runRow = k.db.conn.prepare(
    'select root_run_id, conversation_id, unattended, host_id from runs where id = ?',
  );
  const plans = new Map<string, number>();
  const dynamic = typeof spec.classes === 'function' ? spec.classes : null;
  const fixed = typeof spec.classes === 'function' ? [] : spec.classes;
  return defineTool<I, O>({
    name: spec.name,
    group: spec.group,
    origin: 'native',
    description: spec.description,
    input: spec.input,
    classes: dynamic ? (input: I) => Promise.resolve(dynamic(input)) : fixed,
    ...(dynamic ? { listedClasses: ['read', 'write', 'network'] as const } : {}),
    taints: spec.taints,
    // Agent inputs have no tool timeout (they expire per L09 §5.8.1): the longest the pipeline allows.
    timeout: spec.timeout ?? { defaultMs: 25 * 3_600_000, maxMs: 25 * 3_600_000 },
    maxResultTokens: spec.maxResultTokens,
    concurrency: spec.concurrency,
    deferred: spec.deferred,
    view: spec.view,
    available: (ctx) =>
      spec.available({
        taint: ctx.tainted ? 'tainted' : deps.policy.taint.state(ctx.sessionId),
        model: {
          webSearch:
            spec.providerExecuted && ctx.runId !== undefined
              ? (deps.webSearch?.(ctx.runId) ?? false)
              : false,
          vision: false,
        },
        local: true,
      }),
    async execute(input, ctx: ToolCtx) {
      const row = runRow.get(ctx.runId) as
        | {
            root_run_id: string | null;
            conversation_id: string;
            unattended: number;
            host_id: string | null;
          }
        | undefined;
      const showBlock = (
        block: MessageBlockEntity,
        options?: { replace?: 'plan' },
      ): BlockHandle => {
        const messageId =
          deps.ui.messageOf(ctx.runId) ?? deps.ui.openMessage?.(ctx.runId, ctx.agentId) ?? null;
        if (!messageId) {
          throw new KodaError('core.internal', { detail: 'no open message for the block' });
        }
        const planIndex = options?.replace === 'plan' ? plans.get(ctx.runId) : undefined;
        let index: number;
        if (planIndex === undefined) {
          index = deps.ui.appendBlock(messageId, block);
          if (options?.replace === 'plan') {
            plans.set(ctx.runId, index);
            // Bounded (adv-m3 tools #24): the plan block of the most recent runs only.
            if (plans.size > 1_000) {
              const oldest = plans.keys().next().value;
              if (oldest !== undefined) plans.delete(oldest);
            }
          }
        } else {
          index = planIndex;
          deps.ui.updateBlock(messageId, index, block);
        }
        return { index, update: (next) => deps.ui.updateBlock(messageId, index, next) };
      };
      const uiCtx: UiToolCtx = {
        runId: ctx.runId,
        rootRunId: row?.root_run_id ?? ctx.runId,
        stepId: ctx.stepId,
        sessionId: ctx.sessionId,
        conversationId: row?.conversation_id ?? '',
        agentId: ctx.agentId,
        unattended: row?.unattended === 1,
        local: (row?.host_id ?? null) === null,
        taint: deps.policy.taint.state(ctx.sessionId),
        signal: ctx.signal,
        showBlock,
      };
      // Keyed by step and removed when the call ends: parallel calls of a run each find their own
      // scope, and nothing is kept after the run (adv-m3 tools #19, #24).
      deps.workspaces?.set(ctx.stepId, ctx.scope);
      let result: Awaited<ReturnType<typeof spec.execute>>;
      try {
        result = await spec.execute(input, uiCtx);
      } finally {
        deps.workspaces?.delete(ctx.stepId);
      }
      // `null` is an explicit "not untrusted" (a loopback fetch of the session's own dev server,
      // L08 §5.5): passed through, so the pipeline does not fall back to the static taint (#16).
      return { output: result.output, untrusted: result.untrusted };
    },
  });
}

/** Registers U's UI tools (L08 §5.10 UI group) and re-syncs the definitions (L08 AC 1). */
export function registerUiTools(
  k: Kernel,
  deps: {
    m3: M3Area;
    tools: ToolsModule;
    policy: GuardrailsPolicy;
    engineRuns: Late<EngineRuns>;
    ui: UiCallContext;
    workspaces?: Map<string, ToolScope>;
    webSearch?: (runId: string) => boolean;
    /** U's web and secret tools (`runner-web.ts`), adapted and registered with the UI tools. */
    extra?: (adapt: <I, O>(spec: NativeToolSpec<I, O>) => AnyToolSpec) => AnyToolSpec[];
  },
): void {
  // Row 8 / 9 / 12b: the requests move the run through `waiting_input` (adv-m3 engine #4).
  const inputs = {
    db: k.db,
    inputs: inputRunsOf(k, deps.m3.toolInputs.inputs, {
      runs: deps.engineRuns,
      limits: deps.m3.safety.limits.loop,
      blocks: deps.m3.toolInputs.blocks,
    }),
  };
  const specs = [
    adapt(k, askUserTool(inputs), deps),
    adapt(k, requestDecisionTool(inputs), deps),
    adapt(k, updatePlanTool(), deps),
    adapt(
      k,
      reactTool({
        db: k.db,
        events: sessionLogSink(deps.engineRuns),
        messages: deps.m3.messages,
      }),
      deps,
    ),
    ...(deps.extra?.((spec) => adapt(k, spec, deps)) ?? []),
  ];
  for (const spec of specs) {
    if (!deps.tools.registry.spec(spec.name)) deps.tools.registry.register(spec);
  }
  deps.tools.registry.sync();
}
