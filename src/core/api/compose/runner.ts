import type { VendorWrites } from '../../work/intake';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { hostname } from 'node:os';
import type { ContextModule, ContextResources } from '../../context';
import { createCompactions, familyOfBrand, resolveAutoCompact } from '../../context';
import type { CatalogueModule } from '../../catalogue';
import type { EgressRequest, EngineRuns } from '../../engine';
import {
  autoCompactFromColumn,
  createCallApprovals,
  createRunDriver,
  type RunnerPorts,
} from '../../engine';
import { KodaError, isKodaError } from '../../kernel';
import type { ModelPolicyModule } from '../../model-policy';
import type { buildContent } from './content';
import type { buildLibraries } from './libraries';
import type { HostReads } from './m10-host-reads';
import { createRunRetry, createStepStream, type ProviderNet } from '../../provider-net';
import type { Providers } from '../../providers';
import { createNativeRuntime, createRuntimeRegistry, type RuntimeRegistry } from '../../runtimes';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import type { UsageLedger } from '../../usage';
import { runnerBudgets } from './runner-budgets';
import { summaryNetwork } from './runner-summary';
import type { M3Area } from './m3';
import type { Late } from './late';
import { effortMapperOf } from './provider-net';
import { assemblerPortsOf } from './runner-context';
import type { RoleCalls } from './m6-role-call';
import { titlesOf } from './runner-title';
import { createMedia, type Media } from '../../media';
import type { LinkPreviews, ToolScope } from '../../tools';
import {
  argsSealerOf,
  cryptoRandom,
  registerUiTools,
  toolScopesOf,
  type UiCallContext,
} from './runner-tools';
import { shellLineClasses } from './runner-classes';
import { runEnvironment } from './runner-environment';
import { egressCollector } from './runner-egress';
import { webTools } from './runner-web';
import { createInputBlocks } from './input-blocks';
import { agentFormRunsOf } from './runner-inputs';
import type { HostHome } from '../../host-side/home';
import { nativeRoutingOf, resumeOnTest } from './runner-routing';
import type { HostRunsService } from './m10-host-runs';
import { wireRunHolds } from './runner-holds';
import { trackFileChanges } from './taint-writes';
import { userUrlsOf } from './runner-urls';
import { sessionLogSink } from './m3-wiring';
import type { FakeModelHost, Kernel } from './types';
import type { FakeModelFacade } from '../routes/recovery';
import { noFaults } from '../../kernel/faults';

/**
 * Step 9 of the M3 breakdown §2.5 (package N): the native runtime over provider-net's step stream
 * and one-shot, X's assembler with its real ports, T's pipeline with G's decide, A's approvals,
 * G's taint, A's kill switch and the run scopes, U's UI tools in T's registry, and the run driver
 * attached to S's scheduler (`attachDriver`). A's call side, in-flight work and egress approvals
 * are set on the late hooks of `buildM3`.
 */
export interface RunnerArea {
  /** Also for a run of a host, which makes no title there (R4889). */
  titles: ReturnType<typeof titlesOf>;
  guarded: ReturnType<typeof webTools>['guarded'];
  /** L03 §3: click-to-load remote images (`media.*`, `koda-img`). */
  compactions: ReturnType<typeof createCompactions>;
  media: Media;
  previews: LinkPreviews;
  runtimes: RuntimeRegistry;
  scopes: ReturnType<typeof toolScopesOf>;
  assembly: ReturnType<typeof assemblerPortsOf>;
  driver: ReturnType<typeof createRunDriver>;
  /** Asks for a way to the network after the calls of the step (L09 §5.11). */
  askEgress(runId: string, request: EgressRequest): void;
  /** T's pipeline as built here, and the approval wait it uses (boot recovery, package V). */
  pipeline(): ReturnType<M3Area['tools']['pipeline']>;
  waits: ReturnType<typeof createCallApprovals>['tool'];
  /** Graceful quit (L06 row 32): cut in-flight calls, `running` → `interrupted`. */
  quit(): Promise<void>;
  /** The hold of a run whose SSH host went away while a call of it needed it. */
  heldByHost: ReturnType<typeof wireRunHolds>['heldByHost'];
  close(): void;
}

const DEFAULT_LIMITS = { maxSteps: 60, maxRunMinutes: 30 };
/** Failures that mean the provider was not reached (L04 §6): the `offline` probe failed. */
const UNREACHABLE: ReadonlySet<string> = new Set([
  'provider.unreachable',
  'provider.local_unreachable',
  'provider.timeout',
]);

export function buildRunner(
  k: Kernel,
  deps: {
    secrets: Secrets;
    storage: Storage;
    catalogue: CatalogueModule;
    providers: Late<Providers>;
    net: ProviderNet;
    roleCalls?: () => RoleCalls;
    usage: UsageLedger;
    context: ContextModule;
    content: ReturnType<typeof buildContent>;
    libraries: ReturnType<typeof buildLibraries>['resources'] &
      Pick<ContextResources, 'references' | 'done'>;
    /** On a host the desktop knows what an agent remembers (L24b §5.19). */
    reads?: HostReads['resources'];
    connectedSearch?: Parameters<typeof webTools>[1]['connectedSearch'];
    modelPolicy: ModelPolicyModule;
    m3: M3Area;
    engineRuns: EngineRuns;
    vendorWrites?: Pick<VendorWrites, 'wrote' | 'record'>;
    /** Runs that work on an SSH host. */
    hosts?: () => HostRunsService;
    /** On a host: what its runs wait for from the desktop. */
    home?: Pick<HostHome, 'inputOf' | 'holds'>;
    /** On a host: since when its desktop is linked. */
    linkedAt?: (() => number | undefined) | undefined;
  },
): RunnerArea {
  const { m3, engineRuns } = deps;
  const policy = m3.guardrails.policy;
  const directory = () => deps.providers.get().directory;
  const providers = deps.providers.get();
  const routing = nativeRoutingOf(
    k,
    providers,
    deps.modelPolicy,
    deps.catalogue,
    deps.secrets.held,
  );
  const stepStream = createStepStream({
    languageModel: (target) => deps.net.languageModel(target),
    targets: routing,
    search: () => pipeline().search,
    effort: effortMapperOf(deps.catalogue),
    usage: { record: (event) => deps.usage.record(event) },
    clock: k.clock,
    redactor: deps.secrets.redactor,
    logger: k.logger,
  });
  const runtime = createNativeRuntime({
    now: () => k.clock.now(),
    steps: { stream: (input) => stepStream({ ...input, messages: [...input.messages] }) },
    oneShot: {
      oneShot: async (input) => {
        const out = await deps.net.oneShot({
          modelId: input.modelId,
          purpose: input.purpose,
          system: input.system,
          prompt: input.prompt,
          maxOutputTokens: input.maxOutputTokens,
          signal: input.signal,
          ...(input.attribution ? { attribution: input.attribution } : {}),
          settle: input.settle,
        });
        return { text: out.text, usage: out.usage };
      },
    },
  });
  const { content, libraries } = deps;
  const { attachments } = content.uploads;
  const assembly = assemblerPortsOf(k, {
    resources: {
      ...libraries,
      ...deps.reads,
      groupContext: (id) =>
        engineRuns.external.triggerPayload(id) ?? engineRuns.channels.turnNotes(id),
      subagents: (run) => engineRuns.channels.roster(run.runId),
      attachments: {
        list: attachments.list,
        parts: attachments.parts,
        expose(sessionId) {
          if (policy.taint.state(sessionId) !== 'clean') return;
          k.db.write((tx) => policy.taint.raise(sessionId, 'exposed', 'attachment', tx));
        },
      },
      toolImage: (input) => m3.tools.toolImage(input),
    },
    channels: engineRuns.channels,
    outputDir: m3.guardrails.outputDir,
    secrets: deps.secrets,
    storage: deps.storage,
    providers: deps.providers,
    policy,
    tools: m3.tools,
    sent: deps.context.sentResults,
    random: cryptoRandom,
    environment: runEnvironment(k, {
      scope: m3.guardrails.scope,
      machine: { os: k.ports.runtime.platform, hostAlias: hostname() },
      ...(deps.hosts ? { hosts: deps.hosts } : {}),
    }),
  });
  const compactions = createCompactions({
    db: k.db,
    feed: k.feed,
    events: k.events,
    domainBus: k.domainBus,
    clock: k.clock,
    ids: k.ids,
    engine: engineRuns,
    blobs: deps.storage.blobs,
    taint: policy.taint,
    net: summaryNetwork(k.db, m3.safety.budgets, deps.net),
    profiles: assembly.profiles,
    messages: assembly.messages,
    prepare: (...args) => assembler.prepare(...args),
    redactor: assembly.redactor,
    accounting: deps.context.accounting,
    runtime: {
      supports: (runtime, session) => engineRuns.ctx.cli?.supports(runtime, session) ?? false,
      compact: (...args) => {
        const cli = engineRuns.ctx.cli;
        if (!cli) throw new KodaError('context.unsupported_by_runtime');
        return cli.compact(...args);
      },
    },
    killed: () => m3.safety.killSwitch.isEngaged(),
  });
  const assembler: ReturnType<typeof deps.context.assembler> = deps.context.assembler({
    ...assembly,
    compactions,
  });
  const ctx = engineRuns.ctx;
  const pipelineRef: { current?: ReturnType<M3Area['tools']['pipeline']> } = {};
  const pipeline = () => {
    if (!pipelineRef.current) throw new Error('pipeline not built');
    return pipelineRef.current;
  };
  const callApprovals = createCallApprovals({
    ctx,
    transitions: engineRuns.transitions,
    approvals: m3.safety.approvals,
    decide: (input) => policy.guardrails.decide(input),
    unknown: () => ({
      resolveUnknown: (stepId, answer) => pipeline().resolveUnknown(stepId, answer),
      runAgain: (call, signal) => pipeline().runAgain(call, signal),
      replayArgs: (stepId) => pipeline().replayArgs(stepId),
    }),
    logger: k.logger,
  });
  const agentRow = k.db.conn.prepare(
    'select max_steps_per_run, max_run_minutes, max_output_tokens from agents where id = ?',
  );
  const convRow = k.db.conn.prepare(
    `select c.auto_compact, a.compact_policy, a.max_output_tokens from runs r
       join conversations c on c.id = r.conversation_id join agents a on a.id = r.agent_id
      where r.id = ?`,
  );
  const agentOfRun = k.db.conn.prepare('select agent_id from runs where id = ?').pluck();
  const sessionOfRun = k.db.conn.prepare('select session_id from runs where id = ?').pluck();
  const egressAsks = egressCollector(k.db);
  // L06 §4.2 hold conditions, row 29 and row 27's reset (adv-m3 engine #5).
  const modelOfRun = k.db.conn.prepare('select model_id from runs where id = ?').pluck();
  let onlineAt: number | undefined;
  const offOnline = k.bus.on('network.changed', ({ online }) => {
    onlineAt = online ? k.clock.now() : undefined;
  });
  const holds = wireRunHolds(k, {
    returnedAt: () => deps.linkedAt?.() ?? onlineAt,
    activeCredential: routing.activeCredential,
    vaultLocked: () => deps.secrets.vault.state() !== 'unlocked',
    hostAway: (runId) => deps.hosts?.().away(runId) ?? false,
    ...(deps.home ? { waitsForHome: deps.home.holds } : {}),
    m3,
    engineRuns,
    storage: deps.storage,
    providers: deps.providers,
    // §4.2 `offline` (adv-m3 r2 N4): the connection's model list answers. Only a failure to reach
    // the provider counts as offline; any answer (an error status included) is reachable.
    async reachable(runId) {
      const modelId = modelOfRun.get(runId) as string | undefined;
      if (modelId === undefined || !deps.providers.isSet()) return true;
      try {
        const target = await routing.target(modelId, undefined, runId);
        await deps.net.listModels(target.connection, target.credential);
        return true;
      } catch (error) {
        return !(isKodaError(error) && UNREACHABLE.has(error.code));
      }
    },
  });
  const offUnlock = deps.secrets.vault.onUnlocked(() => engineRuns.scheduler.poke());
  const offTest = resumeOnTest(
    k,
    providers,
    engineRuns,
    routing.activeCredential,
    holds.credentialTested,
  );
  const titles = titlesOf(k, {
    ...(deps.roleCalls ? { roleCalls: deps.roleCalls } : {}),
    runtime,
    policy: deps.modelPolicy.policy,
    killSwitch: m3.safety.killSwitch,
  });
  const ports: RunnerPorts = {
    routing,
    usageReset: holds.usageReset,
    urls: userUrlsOf(k, policy.taint),
    retryModel: createRunRetry({
      clock: k.clock,
      random: cryptoRandom,
      maxRetries: () => k.settings.get('providers.maxRetries'),
    }),
    runtime,
    assembler,
    tools: {
      runStep: (calls, signal) => pipeline().runStep(calls, signal),
      ...(deps.home ? { continueHeld: (run, signal) => pipeline().continueHeld(run, signal) } : {}),
    },
    limits: m3.safety.limits.loop,
    budgets: runnerBudgets(() => m3.safety.budgets),
    approvals: {
      raise: (input, tx) =>
        m3.safety.approvals.raise(
          {
            kind: input.kind,
            subjectRef: input.limit,
            runId: input.runId,
            stepId: null,
            details: input.details,
            options: [],
            reasonCodes: [],
            messageId: input.messageId,
          },
          tx,
        ),
      raiseEgress: ({ runId, request, messageId }, tx) => {
        const agentId = agentOfRun.get(runId) as string | undefined;
        const sessionId = sessionOfRun.get(runId) as string | undefined;
        const tainted = sessionId !== undefined && policy.taint.state(sessionId) === 'tainted';
        const { unconfined } = request;
        if (unconfined)
          return m3.safety.approvals.raise(
            {
              ...{ kind: 'egress', runId, stepId: null, messageId },
              subjectRef: unconfined.subject,
              details: {
                rows: [
                  { labelKey: 'guardrails.detail.host', value: unconfined.hostName },
                  { labelKey: 'guardrails.detail.command', value: unconfined.command },
                ],
                external: false,
                global: false,
              },
              options: ['allow-once', 'deny'],
              reasonCodes: ['host_network'],
            },
            tx,
          );
        // §5.11: never offered in a tainted run for a write-capable host (A drops it unattended).
        const always = !(tainted && request.hostClass === 'write-capable');
        return m3.safety.approvals.raise(
          {
            kind: 'egress',
            runId,
            stepId: null,
            details: {
              rows: [{ labelKey: 'guardrails.detail.target', value: request.host }],
              external: false,
              global: false,
            },
            options: always ? ['allow-once', 'always-allow', 'deny'] : ['allow-once', 'deny'],
            reasonCodes: [],
            target: request.host,
            alwaysOffered: always,
            proposedRule:
              agentId === undefined
                ? null
                : {
                    agentId: agentId as `agt_${string}`,
                    effect: 'allow',
                    matcher: { kind: 'host', host: request.host },
                  },
            messageId,
          },
          tx,
        );
      },
      supersede: (runId, tx) => m3.safety.approvals.supersede(runId, tx),
      cancelInputs: (runId, tx) => void m3.toolInputs.inputs.cancelForRun(runId, tx),
    },
    agents: {
      forRun({ agentId }) {
        const row = agentRow.get(agentId) as
          | { max_steps_per_run: number; max_run_minutes: number; max_output_tokens: number | null }
          | undefined;
        return {
          maxSteps: row?.max_steps_per_run ?? DEFAULT_LIMITS.maxSteps,
          maxRunMinutes: row?.max_run_minutes ?? DEFAULT_LIMITS.maxRunMinutes,
          maxOutputTokens: row?.max_output_tokens ?? null,
        };
      },
    },
    context: {
      streamed: (stepId, text) => deps.context.accounting.noteStreamed(stepId, text),
      closed: (stepId) => deps.context.accounting.stepClosed(stepId),
      retryStep: (stepId, inputTokens) => deps.context.accounting.retryStep(stepId, inputTokens),
      reported(input) {
        const model = directory().model(input.modelId);
        if (!model) return;
        const brand = directory().connection(model.connectionId)?.brand ?? 'custom';
        const row = convRow.get(input.runId) as
          | { auto_compact: string; compact_policy: string; max_output_tokens: number | null }
          | undefined;
        try {
          deps.context.accounting.recordReported({
            sessionId: input.sessionId,
            assembled: input.assembled,
            modelSlug: model.slug,
            family: familyOfBrand(brand),
            modelId: input.modelId,
            limit: {
              profile: model.profile,
              agentMaxOutputTokens: row?.max_output_tokens ?? null,
            },
            autoCompact: resolveAutoCompact(
              autoCompactFromColumn(row?.auto_compact ?? 'inherit'),
              row?.compact_policy === 'off' ? 'off' : 'auto',
            ),
            reported: input.usage,
            asOfSeq: engineRuns.log.lastSeq(input.sessionId),
          });
        } catch (error) {
          k.logger.warn('context snapshot not recorded', { error });
        }
      },
    },
    killSwitch: m3.safety.killSwitch,
    commits: { onCommit: (listener) => k.bus.on('feed.appended', listener) },
    titles,
    retries: {
      takeGrants: (runId) => callApprovals.takeGrants(runId),
      settled: (runId) => callApprovals.settled(runId),
      abort: (runId, reason) => callApprovals.abort(runId, reason),
      abortAll: (reason) => callApprovals.abortAll(reason),
      drained: () => callApprovals.drained(),
    },
    egress: egressAsks,
  };
  const driver = createRunDriver({
    ctx,
    transitions: engineRuns.transitions,
    writer: engineRuns.writer,
    ports,
    logger: k.logger.child({ module: 'runner' }),
  });
  const frameStep = k.db.conn.prepare(
    "select 1 from tool_calls where step_id=? and view_kind='mcp-app'",
  );
  const scopes = toolScopesOf(k, {
    m3,
    accounting: deps.storage.accounting,
    artifacts: content.artifacts,
    checkpoints: { store: engineRuns.checkpoints, storage: deps.storage },
    ...(deps.hosts ? { hosts: deps.hosts } : {}),
  });
  pipelineRef.current = m3.tools.pipeline({
    log: {
      ...driver.toolLog,
      recordedResult: deps.context.sentResults.get,
      recordResult(tx, stepId, text) {
        // Only for a call that made something at a vendor, with its result (L18 §5.12).
        if (deps.vendorWrites?.wrote(stepId)) deps.vendorWrites.record(tx, stepId);
        if (frameStep.get(stepId)) return;
        try {
          deps.context.sentResults.record(stepId, text, tx);
        } catch (error) {
          k.logger.warn('Tool result history unavailable', { stepId });
          if (!tx.conn.inTransaction) throw error;
          // A failed statement can leave the call transaction live. Retry the copy after commit.
          tx.afterCommit(() => k.db.whenIdle(() => deps.context.sentResults.record(stepId, text)));
        }
      },
    },
    // L06 rows 10, 23 (adv-m3 r2 N1): a call of a paused or held run waits for `running`.
    runGate: { untilRunning: (runId, signal) => driver.untilCallable(runId, signal) },
    limits: m3.safety.limits.loop,
    guardrails: {
      decide: (input) => callApprovals.decide(input),
      recordDecision: policy.guardrails.recordDecision,
      shellClasses: shellLineClasses,
    },
    approvals: callApprovals.tool,
    taint: {
      recordUntrusted: (tx, input) =>
        policy.taint.raise(input.sessionId, 'tainted', input.source, tx),
      fileTainted: (realPath, sha256, hostId) => policy.taint.fileMarked(realPath, hostId, sha256),
      pathMoved: ({ runId, workspace, ...move }) =>
        trackFileChanges(k, m3.guardrails, runId, [move.to], { move, workspace }),
      // §5.15 effect 5: a tainted run's file-tool write is marked (adv-m3 guardrails #13).
      fileWritten: (input) =>
        k.db.write((tx) =>
          policy.taint.fileWritten(
            {
              path: input.realPath,
              hostId: input.hostId,
              sha256: input.sha256,
              sessionId: input.sessionId,
              runId: input.runId,
            },
            tx,
          ),
        ),
    },
    killSwitch: m3.safety.killSwitch,
    scopes,
    // Test builds read `KODA_FAULTS` (crash injection for recovery tests, package V).
    faults: __KODA_TEST_HOOKS__ ? (k.ports.faults ?? noFaults) : noFaults,
    random: cryptoRandom,
    sealer: argsSealerOf(deps.secrets),
    ...(deps.home ? { heldArgs: deps.home.inputOf } : {}),
  });
  // The scope of each running UI-tool call, by step id (render_block's local sources, #19).
  const workspaces = new Map<string, ToolScope>();
  const runs = { set: () => undefined, get: () => engineRuns, isSet: () => true };
  const web = webTools(k, {
    ...(deps.connectedSearch ? { connectedSearch: deps.connectedSearch } : {}),
    mediaWorker: content.resources.media,
    taint: policy.taint,
    secrets: {
      agentForms: agentFormRunsOf(k, deps.secrets.agentForms, {
        runs,
        limits: m3.safety.limits.loop,
        blocks: m3.toolInputs.blocks,
      }),
    },
    storage: deps.storage,
    events: sessionLogSink(runs),
    spawner: m3.streamingSpawner,
    sandbox: m3.procs.sandbox.status(),
    workspaces,
  });
  const ui: UiCallContext = {
    messageOf: (runId) => driver.messageOf(runId),
    openMessage: (runId, agentId) => driver.openMessage(runId, agentId),
    appendBlock: (messageId, block) => engineRuns.writer.appendBlock(messageId, block),
    updateBlock: (messageId, index, block) =>
      engineRuns.writer.updateBlock(messageId, index, block, 'system'),
  };
  m3.tools.registerContext({
    ...libraries,
    attachments,
    artifacts: content.artifacts,
    accounting: deps.storage.accounting,
    outputDir: content.agents.output,
    taint: policy.taint,
    messageOf: ui.messageOf,
    appendBlock: ui.appendBlock,
    media: content.resources.media,
    blobs: deps.storage.blobs,
    readBlob: content.readBlob,
  });
  registerUiTools(k, {
    m3,
    tools: m3.tools,
    policy,
    workspaces,
    webSearch(runId) {
      const modelId = modelOfRun.get(runId);
      return typeof modelId === 'string' && directory().model(modelId)?.profile.webSearch === true;
    },
    extra: (adapt) => web.specs(adapt),
    engineRuns: runs,
    ui,
  });
  // A's late hooks (`buildM3`): the call side, in-flight work and egress approvals.
  m3.runner.calls.set(callApprovals.calls);
  m3.runner.abortAll.set(() => driver.abortAll('kill'));
  // P's blocked connections: asked about after the step's calls (L09 §5.11, `askEgress`).
  m3.runner.egress.set({ raise: (input) => egressAsks.add(input.runId, input) });
  // L09 §5.8.2 step 2: approvals project their decision block onto the run's open message.
  m3.runner.blocks.attach(ui);
  m3.toolInputs.blocks.set(createInputBlocks(k, engineRuns.writer));
  engineRuns.attachDriver(driver);
  // L03 §3, §5.10: click-to-load remote images over the same guarded fetch (`image-proxy`).
  const media = createMedia({
    db: k.db,
    clock: k.clock,
    logger: k.logger.child({ module: 'media' }),
    guarded: web.guarded,
    random: (n) => randomBytes(n),
    cacheDir: join(k.opened.layout.root, 'cache', 'img'),
  });
  return {
    titles,
    guarded: web.guarded,
    compactions,
    askEgress: egressAsks.add,
    media,
    previews: web.previews,
    runtimes: createRuntimeRegistry(runtime),
    scopes,
    assembly,
    driver,
    pipeline,
    waits: callApprovals.tool,
    heldByHost: holds.heldByHost,
    async quit() {
      await Promise.all([driver.quit(), compactions.close()]);
    },
    close() {
      offUnlock();
      offTest();
      offOnline();
      holds.close();
      driver.close();
      web.guarded.close();
      runtime.dispose();
    },
  };
}

/** `test.fakeModel.*` (L28 §5.6) over the host's fake model; the script is the host's to parse. */
export function fakeModelFacade(feed: { head(): number }, host: FakeModelHost): FakeModelFacade {
  return {
    load: (connectionId, script) => ({
      value: host.load(connectionId, script),
      changeSeq: feed.head(),
    }),
    calls: (connectionId) => ({ calls: host.calls(connectionId) }),
  };
}
