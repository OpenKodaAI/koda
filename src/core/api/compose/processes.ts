import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ChangeFeed, JsonValue, WriteTx } from '../../db';
import { parseEventPayload } from '@koda/contracts/events';
import type { GuardrailsState } from '@koda/contracts/entities/guardrails';
import {
  createDialer,
  createEgressProxy,
  randomToken,
  type EgressApprovals,
  type EgressDialer,
  type EgressEvents,
  type EgressPolicy,
  type EgressProxy,
} from '../../egress-proxy';
import { KodaError } from '../../kernel';
import { createProcesses, type ProcessesModule, type ChildEnvPolicy } from '../../processes';
import { runtimeEnvironment } from '../../runtimes';
import {
  createCommandFiles,
  type CommandFileDeps,
  type CommandFiles,
  createSandbox,
  createSrtBackend,
  createUnsandboxedTargets,
  gitDirsOf,
  ownBwrap,
  type CoveredRowChange,
  type CoveredWriter,
  type LocalSandbox,
  type HostSandboxStatus,
  type UnsandboxedTargets,
} from '../../sandbox';
import { CONSUMER_ENV, changesPrograms, isListedEnvName, isNeverPassed } from '../../secrets';
import type { SandboxFacade } from '../routes/guardrails';
import type { CoveredSigning } from './covered';
import {
  readExtraOf,
  sandboxedSpawnerOf,
  type SandboxScope,
  type SandboxedSpawner,
  type ShellNetworkTaint,
} from './sandboxed-spawner';
import { resolveBundledRipgrep } from './ripgrep';
import { streamingSpawnerOf } from './streaming-spawner';
import { writtenDenylist } from './guardrails';
import type { Kernel } from './types';

export const childEnvironment: ChildEnvPolicy = {
  isAllowedName(name, scope) {
    if (scope.owner === 'runtime') return runtimeEnvironment.isAllowedName(name, scope);
    const declared =
      scope.owner === 'tool' && !!scope.shellEnvKeys?.includes(name) && !changesPrograms(name);
    return (
      !CONSUMER_ENV['copilot-rpc'].some((key) => key === name.toUpperCase()) &&
      // The browser is started by its library, so its own names never pass here (R4499).
      !CONSUMER_ENV['browser-driver'].some((key) => key === name.toUpperCase()) &&
      // A variable of the shell call, or of the machine that it runs on (L08 §5.10, R4971).
      (isListedEnvName(name) || declared) &&
      !isNeverPassed(name)
    );
  },
};
export interface ProcessesArea {
  files: CommandFiles;
  processes: ProcessesModule;
  sandbox: LocalSandbox;
  egress: EgressProxy;
  killEngaged(): boolean;
  targets: UnsandboxedTargets;
  shellTaint: ShellNetworkTaint;
  /**
   * P2: the spawner of one run's scope (for the runner's workspaces, N): sandboxed requests are
   * confined to the scope's roots with their own egress listener; see `sandboxedSpawnerOf`.
   */
  spawnerFor(scope: SandboxScope): SandboxedSpawner;
  /** Stops the egress proxy and the library's bridges (`closeModules`). */
  close(): Promise<void>;
}

/**
 * Step 4 of the M3 breakdown §2.5 (package P, L06 §2.6, L09 §5.10, §5.11): the process spawner and
 * registry, the sandbox (attached to the spawner as its confiner) and the egress proxy.
 *
 * The consumed ports are the real ones: G's egress lists and denylist, A's `egress` approval and
 * M's covered write (`compose/covered.ts`), each read late where its owner is composed after P.
 */
export interface ProcessesDeps extends Pick<CommandFileDeps, 'review' | 'changedFiles'> {
  signing: CoveredSigning;
  /** M's reader over `unsandboxed_targets` (overlay and locked-vault narrowing). */
  effective: (row: Record<string, string | number | null>) => Record<string, unknown> | null;
  absent?: (row: Record<string, string | number | null>) => Record<string, unknown> | null;
  /** G's built-in denylist plus `guardrails.denylistExtra`, expanded (L09 §5.9, §5.10). */
  denylist: () => readonly string[];
  /** G's per-run host lists (L09 §5.11), late: G is composed after P. */
  egressPolicy: EgressPolicy;
  /** A's `egress` approval (L09 §5.8), late. */
  egressApprovals: EgressApprovals;
  /** The sandboxes of the SSH hosts (L24b §5.7). */
  hosts: HostSandboxStatus;
  /** G's session taint (L08 §5.5, AC 24): a sandboxed command reached the network. */
  shellTaint: ShellNetworkTaint;
  /** Tests only: the upstream dialer (the real one refuses loopback) and the home directory. */
  dialer?: EgressDialer;
  home?: string;
}

export function buildProcesses(k: Kernel, deps: ProcessesDeps): ProcessesArea {
  const platform = k.ports.runtime.platform as NodeJS.Platform;
  const logger = k.logger.child({ module: 'processes' });
  const home = deps.home ?? homedir();
  const processes = createProcesses({
    db: k.db,
    clock: k.clock,
    ids: k.ids,
    logger,
    bootId: k.facts.bootId,
    platform,
    envPolicy: childEnvironment,
    disclaim: k.ports.disclaim,
    winsup: k.ports.winsup,
  });
  // A crash of this Core can then leave children behind (L01 §5.11).
  if (platform === 'win32' && k.ports.winsup === undefined)
    logger.warn('process.no_job', { ends: 'taskkill' });
  const backend = createSrtBackend();
  const files = createCommandFiles({
    db: k.db,
    clock: k.clock,
    ids: k.ids,
    platform,
    logger,
    ...(deps.review ? { review: deps.review } : {}),
    ...(deps.changedFiles ? { changedFiles: deps.changedFiles } : {}),
  });
  const denyEntries = writtenDenylist(k, deps.home);
  const sandbox = createSandbox({
    files,
    platform,
    probe: processes.probe,
    backend,
    logger: k.logger.child({ module: 'sandbox' }),
    context: () => ({
      home,
      dataDirs: [k.opened.layout.root],
      denylist: deps.denylist(),
      denyEntries: denyEntries(),
    }),
    listDir: (path) => {
      try {
        return readdirSync(path);
      } catch {
        return [];
      }
    },
    ripgrep: resolveBundledRipgrep,
    ownBwrap: () =>
      ownBwrap({
        path: process.env.PATH,
        folder: join(k.opened.layout.root, 'sandbox'),
        id: () => k.ids.ulid(),
      }),
    osRelease: () => {
      try {
        return readFileSync('/etc/os-release', 'utf8');
      } catch {
        return null;
      }
    },
  });
  processes.setConfiner(sandbox);
  const egress = createEgressProxy({
    policy: deps.egressPolicy,
    approvals: deps.egressApprovals,
    events: egressEvents(k),
    dialer: deps.dialer ?? createDialer(),
    token: randomToken,
    logger: k.logger.child({ module: 'egress-proxy' }),
  });
  const targets = createUnsandboxedTargets({
    db: k.db,
    clock: k.clock,
    platform,
    sandbox,
    hosts: deps.hosts,
    covered: coveredWriter(k, deps.signing),
    feed: k.feed,
    absent: (row) => (deps.absent ? asTarget(deps.absent({ ...row })) : null),
    effective: (row) => {
      const out = deps.effective({ ...row });
      return out === null
        ? null
        : {
            allow_unsandboxed: Number(out.allow_unsandboxed ?? 0),
            ack_at: typeof out.ack_at === 'number' ? out.ack_at : null,
            ack_source: typeof out.ack_source === 'string' ? out.ack_source : null,
          };
    },
  });
  // The probe spawns two short-lived binaries; safe mode starts no background work (L01 §5.3).
  if (!k.config.safeMode) void sandbox.probe();
  const base = streamingSpawnerOf(processes.spawner, platform);
  const spawnDeps = {
    egress,
    taint: deps.shellTaint,
    ...(deps.changedFiles ? { changedFiles: deps.changedFiles } : {}),
    readExtra: () => readExtraOf(k.settings.get('guardrails.sandboxReadExtra'), home),
    gitDirs: gitDirsOf,
    logger: k.logger.child({ module: 'sandbox' }),
  };
  return {
    processes,
    files,
    sandbox,
    egress,
    killEngaged: () => deps.egressPolicy.killEngaged?.() ?? false,
    shellTaint: deps.shellTaint,
    targets,
    spawnerFor: (scope) => sandboxedSpawnerOf(base, spawnDeps, scope),
    // The library is a process singleton: release it so the next Core in this process starts
    // it with its own proxy port (N2's finding).
    close: async () => {
      await egress.close();
      await backend.reset().catch(() => undefined);
    },
  };
}

/** The stored `egress.blocked` event (L09 §3.4), host only. */
export function egressEvents(k: Pick<Kernel, 'db' | 'events'>): EgressEvents {
  return {
    blocked(payload) {
      const parsed = parseEventPayload('egress.blocked', payload);
      if (!parsed.success) throw new KodaError('core.internal', { detail: 'bad egress.blocked' });
      k.db.write((tx) =>
        k.events.append(tx, {
          name: 'egress.blocked',
          principal: 'system',
          payload: parsed.data as Record<string, JsonValue>,
          entityKind: 'run',
          entityId: payload.runId,
        }),
      );
    },
  };
}

/**
 * M's covered write (L03 §5.14) as the sandbox consumes it (`compose/covered.ts`). A widening is
 * signed (`vault.locked` while locked); a narrowing is signed when the vault is unlocked and goes
 * to the overlay otherwise, read back through M's reader (`effective`) until the merge.
 */
export function coveredWriter(
  k: Pick<Kernel, 'db' | 'feed'>,
  signing: CoveredSigning,
): CoveredWriter {
  const signed = (change: CoveredRowChange, apply: (tx: WriteTx) => void) =>
    signing.write([change], (tx, ticket) => {
      apply(tx);
      signing.signStored(tx, change.table, change.key, ticket);
    });
  return {
    async widen(change, apply) {
      if (!signing.unlocked()) throw new KodaError('vault.locked');
      await signed(change, apply);
    },
    async narrow(change, apply) {
      if (signing.unlocked()) {
        await signed(change, apply);
        return;
      }
      k.db.write((tx) => {
        signing.narrowLocked(tx, change.table, change.key, change.values, 'system');
        k.feed.append(tx, [{ topic: 'guardrails', entityId: null, op: 'invalidate' }]);
      });
    },
  };
}

/**
 * `guardrails.setAllowUnsandboxed` (L09 §5.10): the write, then G's state (whose `sandbox` rows are
 * `targets.rows()`) and the change seq of the write. Built once G offers its state reader.
 */
export function sandboxFacade(deps: {
  feed: Pick<ChangeFeed, 'head'>;
  targets: UnsandboxedTargets;
  state: () => GuardrailsState;
}): SandboxFacade {
  return {
    async setAllowUnsandboxed(input, context) {
      await deps.targets.set(
        {
          value: input.value,
          ...(input.acknowledge === undefined ? {} : { acknowledge: input.acknowledge }),
          ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
        },
        context.principal,
      );
      return { value: deps.state(), changeSeq: deps.feed.head() };
    },
  };
}

/** M's read of an `unsandboxed_targets` row as the switch's row shape. */
function asTarget(out: Record<string, unknown> | null) {
  return out === null
    ? null
    : {
        allow_unsandboxed: Number(out.allow_unsandboxed ?? 0),
        ack_at: typeof out.ack_at === 'number' ? out.ack_at : null,
        ack_source: typeof out.ack_source === 'string' ? out.ack_source : null,
      };
}
