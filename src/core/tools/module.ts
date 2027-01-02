import type { ProjectGitTools } from '../code';
import type { ForgeAccountWait, ForgeAgentTools, ForgePolicy } from '../forge';
import { forgeTools } from './forge/catalogue';
import { gitTools, type GitEgress } from './git/catalogue';
import { join } from 'node:path';
import type { ChangeFeed, Db, EventStore, SettingsRepository } from '../db';
import type { KillSwitch } from '../guardrails';
import type { FaultPoints } from '../kernel/faults';
import type { Clock, IdGenerator, RandomSource } from '../kernel';
import type { SecretRedactor } from '../secrets';
import { purgeTrash } from '../workspace';
import { contextTools } from './context/catalogue';
import type { ContextToolDeps } from './context/ports';
import { createToolsFacade, type ToolsFacade } from './facade';
import { imageForStep, type FileMedia, type ToolImageRequest } from './files/media';
import type { OutputOwner } from './files/output';
import { createReadLedger, fileTools } from './files/catalogue';
import { createJobManager, type JobManager } from './jobs/jobs';
import { loadConnections, toolSearchTool } from './meta/tool-search';
import {
  createToolPipeline,
  type Pipeline,
  type PipelineDeps,
  type RunGate,
} from './pipeline/pipeline';
import type {
  DynamicToolSource,
  ToolApprovals,
  ToolArgsSealer,
  ToolBlobs,
  ToolCoveredWrites,
  ToolGuardrails,
  ToolScopes,
  ToolSessionLog,
  ToolTaint,
} from './ports';
import { createRegistry, type Registry, type RegistryDeps } from './registry/registry';
import type { AnyToolSpec } from './registry/spec';
import { createResultStore, type ResultStore } from './result-store/result-store';
import { shellChildEnv, shellTools } from './shell/catalogue';
import { workTools, type WorkTools } from './work/catalogue';

/**
 * The tools module (L08) as `compose/tools.ts` builds it: the registry with T's native groups
 * (`files`, `shell`, `meta`), the result store, the job manager and the RPC facade. The pipeline
 * needs S, G, A and the run scopes; `pipeline(ports)` builds it once those modules are composed.
 */

export interface ToolsModuleDeps {
  dynamic?: DynamicToolSource;
  divert?: NonNullable<RegistryDeps['divert']>;
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  settings: SettingsRepository;
  clock: Clock;
  ids: IdGenerator;
  redactor: SecretRedactor;
  covered: ToolCoveredWrites;
  blobs: ToolBlobs;
  /** `<data dir>`: jobs ring files in `jobs/`, the run trash in `trash/`. */
  dataDir: string;
  /** The Core's environment (the shell child env is built from it by allow-list). */
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  /** On a host: the variables that its desktop sent for the shell of this run (L24b §5.5). */
  shellEnv?(runId: string): Readonly<Record<string, string>>;
  shellPath: string;
  /** Flags before the shell line (`ShellDeps.shellArgs`); `-c` when absent. */
  shellArgs?: readonly string[];
  /** G's shell classes (L09 §5.7.3); until G lands every line is `execute`. */
  shellClasses?: ToolGuardrails['shellClasses'];
  /** Specs of other packages (U) and of test builds (fixture tools), registered before the sync. */
  extraSpecs?: readonly AnyToolSpec[];
}

export type PipelineLimits = NonNullable<PipelineDeps['limits']>;

export interface PipelinePorts {
  log: ToolSessionLog;
  guardrails: ToolGuardrails;
  approvals: ToolApprovals;
  taint: ToolTaint;
  killSwitch: KillSwitch;
  scopes: ToolScopes;
  faults: FaultPoints;
  random: RandomSource;
  /** A's identical-call rule (L09 §5.12, AC 29), asked before the decision. */
  limits?: PipelineLimits;
  /** M: seals the exact args of replayable calls (L08 §5.6 "Replay"). */
  sealer?: ToolArgsSealer;
  /** S's run state: no call of a run that is not `running` starts (L06 rows 10, 23; r2 N1). */
  runGate?: RunGate;
}

export interface ToolsModule {
  registry: Registry;
  registerGit(git: ProjectGitTools, egress: GitEgress): void;
  registerForge(
    forge: ForgeAgentTools,
    git: ProjectGitTools,
    policy: ForgePolicy,
    wait: ForgeAccountWait,
  ): void;
  registerContext(owners: ContextToolDeps & Omit<OutputOwner & FileMedia, 'db'>): void;
  /** M7: tasks (L17), routines (L18), channels and delegation (L19), one call per owner. */
  registerWork(owners: WorkTools): void;
  /** M9: the tools of a page and of the screen (L23 §3.2), made by `core/computer`. */
  registerComputer(specs: readonly AnyToolSpec[]): void;
  toolImage(input: ToolImageRequest): ReturnType<typeof imageForStep>;
  /** The tools of connections that the message of a run names (L19 §5.1.2), by connection. */
  connections(
    run: { runId: string; sessionId: string; agentId: string },
    origins: readonly string[],
  ): ReadonlyMap<string, readonly string[]>;
  results: ResultStore;
  jobs: JobManager;
  facade: ToolsFacade;
  /** Boot: definitions upsert (L08 AC 1), lost jobs, the trash purge (`tools.trashRetentionDays`). */
  boot(): Promise<void>;
  /** What tools deleted longer ago than that; also once a day (L08 §5.7). */
  purge(): Promise<number>;
  /** Core quit: every running job is killed (§5.6). */
  close(): void;
  pipeline(ports: PipelinePorts): Pipeline;
}

const TRASH_DEFAULT_DAYS = 7;

export function createToolsModule(deps: ToolsModuleDeps): ToolsModule {
  const registry = createRegistry(deps);
  const results = createResultStore(deps);
  const jobs = createJobManager({ ...deps, dir: join(deps.dataDir, 'jobs') });
  const ledger = createReadLedger();
  const taintLate: { taint: Pick<ToolTaint, 'fileTainted' | 'fileWritten' | 'pathMoved'> } = {
    taint: { fileTainted: () => false },
  };
  const logLate: { log: ToolSessionLog | null } = { log: null };
  const log: Pick<ToolSessionLog, 'append'> = { append: (tx, e) => logLate.log?.append(tx, e) };
  let output: (OutputOwner & FileMedia) | undefined;
  const specs: AnyToolSpec[] = [
    ...fileTools({
      ledger,
      output: () => output,
      media: () => output,
      results,
      taint: {
        fileTainted: (...file) => taintLate.taint.fileTainted(...file),
        fileWritten: (input) => taintLate.taint.fileWritten?.(input),
        pathMoved: (input) => taintLate.taint.pathMoved?.(input) ?? Promise.resolve(),
      },
    }),
    ...shellTools({
      db: deps.db,
      guardrails: { shellClasses: deps.shellClasses ?? (() => ['execute']) },
      jobs,
      redactor: deps.redactor,
      childEnv: shellChildEnv({
        source: deps.env,
        platform: deps.platform,
        redactor: deps.redactor,
      }),
      ...(deps.shellEnv ? { given: deps.shellEnv } : {}),
      shellPath: deps.shellPath,
      ...(deps.shellArgs ? { shellArgs: deps.shellArgs } : {}),
    }),
    toolSearchTool({
      db: deps.db,
      clock: deps.clock,
      registry,
      log,
    }),
    ...(deps.extraSpecs ?? []),
  ];
  for (const spec of specs) registry.register(spec);
  const purge = () => {
    const days = deps.settings.get('tools.trashRetentionDays');
    return purgeTrash(
      join(deps.dataDir, 'trash'),
      deps.clock.now(),
      typeof days === 'number' ? days : TRASH_DEFAULT_DAYS,
    );
  };

  return {
    registry,
    results,
    jobs,
    async toolImage(input) {
      return output ? imageForStep(output, input) : undefined;
    },
    connections: (run, origins) =>
      loadConnections({ db: deps.db, registry, log }, { ...run, clock: deps.clock }, origins),
    registerForge(forge, git, policy, wait) {
      for (const spec of forgeTools(forge(git, policy, wait))) registry.register(spec);
      registry.sync();
    },
    registerGit(git, egress) {
      for (const spec of gitTools(git, egress)) registry.register(spec);
      registry.sync();
    },
    registerComputer(specs) {
      for (const spec of specs) registry.register(spec);
      registry.sync();
    },
    registerWork(owners) {
      for (const spec of workTools(owners)) registry.register(spec);
      registry.sync();
    },
    registerContext(owners) {
      output = { ...owners, db: deps.db };
      for (const spec of contextTools({ ...owners, db: deps.db, registry, log }))
        registry.register(spec);
      registry.sync();
    },
    facade: createToolsFacade({ ...deps, registry, results, jobs }),
    async boot() {
      registry.sync();
      jobs.reconcileAtBoot();
      await purge();
    },
    purge,
    close: () => jobs.killAll(),
    pipeline(ports) {
      taintLate.taint = ports.taint;
      logLate.log = ports.log;
      return createToolPipeline({ ...deps, ...ports, registry, results });
    },
  };
}
