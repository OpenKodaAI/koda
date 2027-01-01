import { createHash } from 'node:crypto';
import type { ToolClass } from '@koda/contracts/entities/tool';
import { KodaError } from '../kernel';
import type { CallFacts, PolicyContext } from './decide/types';
import type {
  CoveredRows,
  PolicyEnvironment,
  RunFactsSource,
  RunPolicyFacts,
  ToolClassesSource,
} from './ports';

/**
 * Test builders and fakes of the guardrails module (package G). Test-only: not exported from
 * `index.ts`. Paths are POSIX strings under a fixed fake home; nothing here touches the disk.
 */

export const HOME = '/home/u';
export const OUT = '/home/u/Koda/agents/ada';
export const WORKTREE = '/home/u/src/app';
export const DATA_DIR = '/home/u/.config/Koda';
/** Valid session ids (`ses_` + ULID) for event payloads. */
export const sessionId = (n: number): string => `ses_${String(n).padStart(26, '0')}`;

export function callFacts(overrides: Partial<CallFacts> = {}): CallFacts {
  return {
    toolName: 'fixture_tool',
    classes: [],
    persistence: null,
    fileTool: false,
    notExposed: false,
    audienceRefused: false,
    paths: [],
    command: null,
    urls: [],
    recipient: null,
    deleteCount: null,
    recursiveDelete: false,
    protectedRecord: null,
    preauthorisedSend: false,
    replyInPlace: false,
    grantBorrowed: false,
    externalRead: false,
    computerOwnObservationOnly: false,
    skillFolderWrite: false,
    ...overrides,
  };
}

/** A call with the given classes and, for file classes, a target inside the output folder. */
export function classCall(
  classes: readonly ToolClass[],
  overrides: Partial<CallFacts> = {},
): CallFacts {
  return callFacts({ toolName: `fixture_${classes.join('_') || 'inert'}`, classes, ...overrides });
}

export interface ContextOverrides extends Partial<PolicyContext> {
  firstUse?: boolean;
  knownRecipients?: readonly string[];
  freeUrls?: readonly string[];
  entries?: Readonly<Record<string, number>>;
  sensitiveDirs?: readonly string[];
}

export function policyContext(overrides: ContextOverrides = {}): PolicyContext {
  const { firstUse, knownRecipients, freeUrls, entries, sensitiveDirs, ...rest } = overrides;
  return {
    killEngaged: false,
    mode: 'ask',
    unattended: false,
    taint: 'clean',
    flags: { send: true, spend: true, delete: true, publish: true },
    restrictToOutputDir: true,
    scope: {
      read: [OUT, WORKTREE],
      write: [OUT, WORKTREE],
      denylist: [DATA_DIR, `${HOME}/.ssh`, `${HOME}/.vault-token`, `${HOME}/.zsh_history`],
      cwd: OUT,
      caseInsensitive: false,
    },
    matchEnv: { home: HOME, caseInsensitive: false },
    outputDir: OUT,
    storageFull: false,
    sandbox: { required: true, active: true, allowUnsandboxed: false },
    grant: null,
    rules: [],
    firstUseRecorded: () => firstUse ?? true,
    recipientKnown: (r) => (knownRecipients ?? []).includes(r.target),
    urlFree: (url) => (freeUrls ?? []).includes(url),
    countEntries: (path, limit) => Math.min(entries?.[path] ?? 0, limit),
    sensitiveUnder: (path) =>
      (sensitiveDirs ?? []).some(
        (d) => d === path || path.startsWith(`${d}/`) || d.startsWith(`${path}/`),
      )
        ? 'found'
        : 'none',
    ...rest,
  };
}

// ---------------------------------------------------------------------------------------------
// Fakes of the ports G consumes (other packages implement them).

/** M's covered-row protocol: an HMAC stand-in that signs `mac:<hex>` while unlocked. */
export class FakeCoveredRows implements CoveredRows {
  locked = false;
  readonly signed: string[] = [];
  unlocked(): boolean {
    return !this.locked;
  }
  prepare(): Promise<unknown> {
    return this.locked
      ? Promise.reject(new KodaError('vault.locked'))
      : Promise.resolve({ ticket: true });
  }
  sign(table: string, key: string, canonical: Buffer): string {
    this.signed.push(`${table}/${key}`);
    return fakeMac(table, key, canonical);
  }
  verify(table: string, key: string, canonical: Buffer, mac: string): boolean {
    // M honours a seeded egress default as its reset (the compiled list) until it signs it at
    // the first unlock (L03 §5.14); the fake stands in for that with the seeded `unsigned` rows.
    if (table === 'egress_hosts' && mac === 'unsigned') return true;
    return mac === fakeMac(table, key, canonical);
  }
  readonly applied: unknown[] = [];
  readonly revoked: string[] = [];
  apply(_tx: unknown, ticket: unknown): void {
    this.applied.push(ticket);
  }
  revoke(_tx: unknown, table: string, key: string): void {
    this.revoked.push(`${table}/${key}`);
  }
}

const fakeMac = (table: string, key: string, canonical: Buffer) =>
  `mac:${createHash('sha256').update(`${table}|${key}|`).update(canonical).digest('hex')}`;

export function runFacts(overrides: Partial<RunPolicyFacts> = {}): RunPolicyFacts {
  return {
    runId: 'run_01',
    rootRunId: 'run_01',
    sessionId: sessionId(1),
    agentId: 'agt_01',
    unattended: false,
    principal: 'local-desktop',
    instructionSource: 'owner',
    conversationMode: 'ask',
    agentMode: 'full-access',
    agentMacValid: true,
    delegationCap: null,
    originModeCap: null,
    runtime: 'native',
    hostId: null,
    flags: { send: true, spend: true, delete: true, publish: true },
    restrictToOutputDir: true,
    outputDir: OUT,
    extraDirs: [],
    worktree: null,
    repoRoot: null,
    tempDir: null,
    ...overrides,
  };
}

/** Run facts keyed by run and session id. */
export class FakeRunFacts implements RunFactsSource {
  readonly runs = new Map<string, RunPolicyFacts>();
  readonly runtimes = new Map<string, string>([['agt_01', 'native']]);
  add(facts: RunPolicyFacts): this {
    this.runs.set(facts.runId ?? facts.sessionId, facts);
    return this;
  }
  forRun(runId: string): RunPolicyFacts | null {
    return this.runs.get(runId) ?? null;
  }
  forSession(sessionId: string): RunPolicyFacts | null {
    return [...this.runs.values()].find((f) => f.sessionId === sessionId) ?? null;
  }
  agentRuntime(agentId: string): string | undefined {
    return this.runtimes.get(agentId);
  }
}

export const fakeTools = (
  table: Record<string, { classes: ToolClass[]; dynamicClasses?: boolean }>,
): ToolClassesSource => ({
  lookup: (name) => {
    const entry = table[name];
    return entry ? { classes: entry.classes, dynamicClasses: entry.dynamicClasses ?? false } : null;
  },
});

export class FakeEnvironment implements PolicyEnvironment {
  kill = false;
  sandboxFacts = { required: true, active: true, allowUnsandboxed: false, acknowledged: false };
  capped = false;
  full = false;
  killEngaged(): boolean {
    return this.kill;
  }
  sandbox() {
    return this.sandboxFacts;
  }
  integrityCapped(): boolean {
    return this.capped;
  }
  storageFull(): boolean {
    return this.full;
  }
}
