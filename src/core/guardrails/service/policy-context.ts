import { isId } from '@koda/contracts/ids';
import { KodaError } from '../../kernel';
import { samePath, resolveAgainst } from '../paths/scope';
import type { EffectiveMode } from '@koda/contracts/entities/guardrails';
import type { PolicyContext } from '../decide/types';
import { effectiveMode as computeMode, type ModeCap } from '../modes/effective';
import { countEntries } from '../paths/count';
import { gitRefs } from '../paths/git-refs';
import { namesUnder, scanSensitive } from '../paths/scan';
import { realpathAll, type PathFlavour, type RealpathAllOptions } from '../paths/resolve';
import type { ScopeRoots } from '../paths/scope';
import type { RunPolicyFacts } from '../ports';
import type { FirstUseStore } from '../audit/first-use';
import type { RunRules } from '../rules/of-run';
import type { RuleStore } from '../rules/store';
import type { TaintStore } from '../taint/store';
import type { PolicyEnvironment } from '../ports';

/**
 * Assembles the `PolicyContext` of one run from its facts and G's stores (L09 §5.1, §5.9). The
 * scope roots are the §5.9 table; the denylist is the built-in list plus the user's extra entries.
 */

export interface MachineFacts {
  home: string;
  caseInsensitive: boolean;
  /** Realpathed built-in denylist plus `guardrails.denylistExtra`. */
  denylist(): readonly string[];
  vaultUnlocked(): boolean;
  /** The host's path rules unless given; injected for tests of other platforms. */
  flavour?: PathFlavour;
  /** The host's realpath unless given; injected for tests of other platforms. */
  realpath?: (path: string) => string;
  /** The disk of this computer unless given. */
  countEntries?: PolicyContext['countEntries'];
  sensitiveUnder?: PolicyContext['sensitiveUnder'];
}

/** How this machine realpaths a path (§5.9 step 2): the scope roots and the path arguments alike. */
export function realpathOptions(machine: MachineFacts): RealpathAllOptions {
  return {
    ...(machine.flavour ? { flavour: machine.flavour } : {}),
    ...(machine.realpath ? { realpath: machine.realpath } : {}),
  };
}

export function matchEnvOf(machine: MachineFacts): PolicyContext['matchEnv'] {
  return {
    home: realpathAll([machine.home], realpathOptions(machine))[0] ?? machine.home,
    caseInsensitive: machine.caseInsensitive,
  };
}

export interface ContextDeps {
  machine: MachineFacts;
  /** A remote host. Refuses one that never said where its folders are. */
  hostMachine?(hostId: string): MachineFacts;
  env: PolicyEnvironment;
  rules: RuleStore;
  /** On a host: what the person allowed for the rest of a run (L24b §5.18). */
  runRules?: RunRules;
  taint: TaintStore;
  firstUse: FirstUseStore;
}

/** The computer that the calls of a run act on. */
export function machineOf(deps: Pick<ContextDeps, 'machine' | 'hostMachine'>, host: string | null) {
  if (host === null) return deps.machine;
  if (!deps.hostMachine) throw new KodaError('host.not_found');
  return deps.hostMachine(host);
}

export function modeOf(
  facts: RunPolicyFacts,
  deps: ContextDeps,
): { mode: EffectiveMode; caps: ModeCap[] } {
  const sandbox = deps.env.sandbox(facts.hostId);
  return computeMode({
    conversationMode: facts.conversationMode,
    agentMode: facts.agentMode,
    agentMacValid: facts.agentMacValid,
    unattended: facts.unattended,
    initiatingPrincipal: facts.principal,
    instructionSource: facts.instructionSource,
    delegationCap: facts.delegationCap,
    originModeCap: facts.originModeCap,
    runtimeMax: facts.runtimeMax ?? 'full-access',
    // §5.10: a target without an active sandbox caps at `auto-edit` until it is acknowledged,
    // whatever its switch says and whether or not a sandbox is required there (Windows).
    unacknowledgedUnsandboxed: !sandbox.active && !sandbox.acknowledged,
    reviewPending: deps.env.integrityCapped(),
    anchorUnconfirmed: false,
    vaultUnlocked: deps.machine.vaultUnlocked(),
  });
}

/**
 * The §5.9 roots, realpathed like a path argument (deepest existing ancestor, then the missing
 * rest): T's path facts and G's own derivation are realpaths, so a root stored as written
 * (`~/Koda/agents/ada` under a symlinked or 8.3-named ancestor: macOS `/var` → `/private/var`,
 * `/home` → `/System/Volumes/Data/home`, Windows `RUNNER~1`) would put the run's own output folder
 * outside its scope.
 */
export function scopeOf(facts: RunPolicyFacts, machine: MachineFacts): ScopeRoots {
  const real = (paths: string[]) => realpathAll(paths, realpathOptions(machine));
  if (facts.instructionSource === 'external') {
    if (!isId('cnv', facts.conversationId)) throw new KodaError('run.external_session_required');
    const [base] = real([facts.outputDir]);
    if (!base) throw new KodaError('run.external_session_required');
    const root = resolveAgainst(base, 'external/' + facts.conversationId);
    const [actual] = real([root]);
    if (!actual || !samePath(actual, root, machine.caseInsensitive))
      throw new KodaError('guardrail.denied');
    return {
      read: [actual],
      write: [actual],
      cwd: actual,
      denylist: machine.denylist(),
      caseInsensitive: machine.caseInsensitive,
    };
  }
  const read = [facts.outputDir, ...facts.extraDirs.map((d) => d.path)];
  const write = [
    facts.outputDir,
    ...facts.extraDirs.filter((d) => d.access === 'write').map((d) => d.path),
  ];
  if (facts.worktree) {
    for (const root of [facts.worktree, facts.repoRoot]) {
      if (!root) continue;
      const [current] = real([root]);
      if (!current || !samePath(root, current, machine.caseInsensitive))
        throw new KodaError('code.path_denied');
    }
    read.push(facts.worktree);
    write.push(facts.worktree);
  }
  if (facts.repoRoot) read.push(facts.repoRoot);
  if (facts.tempDir) {
    read.push(facts.tempDir);
    write.push(facts.tempDir);
  }
  return {
    read: real(read),
    write: real(write),
    denylist: machine.denylist(),
    cwd: facts.worktree ?? real([facts.outputDir])[0] ?? facts.outputDir,
    caseInsensitive: machine.caseInsensitive,
  };
}

export function policyContextFor(
  facts: RunPolicyFacts,
  deps: ContextDeps,
  extra: { grant: PolicyContext['grant']; scopeFacts?: RunPolicyFacts } = { grant: null },
): { ctx: PolicyContext; caps: ModeCap[] } {
  const { mode, caps } = modeOf(facts, deps);
  // An app supplies external instructions within the original run's filesystem scope.
  const scopeFacts = extra.scopeFacts ?? facts;
  const machine = machineOf(deps, facts.hostId);
  const scope = scopeOf(scopeFacts, machine);
  const rootRunId = facts.rootRunId;
  const ctx: PolicyContext = {
    killEngaged: deps.env.killEngaged(),
    mode,
    unattended: facts.unattended,
    taint:
      facts.instructionSource === 'external' || facts.tainted
        ? 'tainted'
        : deps.taint.state(facts.sessionId),
    flags: facts.flags,
    restrictToOutputDir: facts.instructionSource === 'external' || facts.restrictToOutputDir,
    scope,
    matchEnv: matchEnvOf(machine),
    outputDir:
      scopeFacts.instructionSource === 'external'
        ? scope.cwd
        : (realpathAll([facts.outputDir], realpathOptions(machine))[0] ?? facts.outputDir),
    // The limit is one of this computer's disk.
    storageFull: facts.hostId === null && deps.env.storageFull(facts.agentId, facts.outputDir),
    sandbox: deps.env.sandbox(facts.hostId),
    grant: extra.grant,
    rules: [
      ...deps.rules.compiled(facts.agentId, facts.automation?.id),
      ...((rootRunId !== null && deps.runRules?.(rootRunId, facts.agentId)) || []),
    ],
    firstUseRecorded: (tool, cls) => deps.firstUse.recorded(facts.agentId, tool, cls),
    recipientKnown: (r) => deps.firstUse.recipientKnown(facts.agentId, r),
    urlFree: (url) => rootRunId !== null && deps.taint.urlFree(rootRunId, url),
    countEntries: machine.countEntries ?? countEntries,
    sensitiveUnder: machine.sensitiveUnder ?? scanSensitive,
    ...(facts.hostId === null ? { namesUnder, gitRefs } : {}),
    // Shell operands are realpathed like file-tool paths (§5.9 step 2; adv-m3 #8).
    realpath: (abs) => realpathAll([abs], realpathOptions(machine))[0] ?? abs,
  };
  return { ctx, caps };
}
