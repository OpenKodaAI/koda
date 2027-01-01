import type { ApprovalDetails } from '@koda/contracts/entities/approval';
import type {
  EffectiveMode,
  ReasonCode,
  RuleFields,
  RuleMatcher,
  TaintState,
} from '@koda/contracts/entities/guardrails';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { ShellTarget } from '../argv/types';
import type { GitRefs } from '../paths/git-refs';
import type { ScopeRoots } from '../paths/scope';
import type { MatchEnv, Recipient } from '../rules/matchers';

/**
 * The inputs of the pure decision function (L09 §5.1, §5.2): what the call is (`CallFacts`) and
 * what is true for its run (`PolicyContext`). `decide` in `guardrails.ts` assembles both from the
 * ports; tests build them directly, which is how the §5.2 table is generated (AC 3).
 */

export interface PathTarget {
  /** Absolute realpath (§5.9 steps 1–2 already applied by the caller). */
  path: string;
  access: 'read' | 'write' | 'delete';
}

/** Persistence of a tool that writes Koda records the agent owns (L08 §2.1). */
export type Persistence = 'memory' | 'skill' | 'routine' | 'record';

/** L23 §5.5. Read again for each decision and right before the action, so a taint takes a grant away. */
export interface ComputerFacts {
  /** The action asks each time, and no grant covers it. */
  askAlways: boolean;
  /** "Allow for this session" already covers it. */
  granted: boolean;
  grantOffered: boolean;
}

export interface CallFacts {
  /** The CLI itself performs this operation outside Koda's native process sandbox. */
  unconfinedRuntime?: true;
  git?: { target: string; skipHooks: boolean; force: boolean; nonAtomicHead?: string };
  toolName: string;
  /** Declared effective classes (L08 §5.3 step 2). */
  classes: readonly ToolClass[];
  persistence: Persistence | null;
  /** What the card says in place of the name of the tool. Never judged (L19 §3.5). */
  about?: ApprovalDetails['rows'];
  /** A native file tool (`write_file`, `move_path`, `delete_path`, …): step 4 applies. */
  fileTool: boolean;
  /** Step 1 reasons the caller knows: disabled, grant off, account or scope not permitted. */
  notExposed: boolean;
  /** Step 2: a delegation or assignment target the §5.6.2/§5.6.3 rules refuse. */
  audienceRefused: boolean;
  paths: readonly PathTarget[];
  /**
   * A shell line and its target (`win32` lines use the PowerShell tokenizer), with the call's own
   * working directory (realpath; relative operands resolve against it, and outside the read roots
   * it is a read outside them) and the names of the variables the call sets out of band (`shell
   * { env }`): any of them means no allow rule and no read-only class, as a leading `NAME=value`
   * does (adv-m3 guardrails #3).
   */
  command: {
    line: string;
    target: ShellTarget;
    cwd?: string;
    env?: readonly string[];
    /**
     * The line was rebuilt from stored (redacted or truncated) args, so it may differ from what
     * runs: it is read as opaque (adv-m3 round 2 N1).
     */
    inexact?: true;
  } | null;
  /**
   * The facts were derived from stored args that were redacted or truncated (a retry after the
   * prepared facts were lost): the call never gets `allow` without an answer (round 2 N1).
   */
  inexact?: boolean;
  /** URLs of a native fetch (`web_fetch`, `browser_open`, a remote `render_block` URL). */
  urls: readonly string[];
  recipient: Recipient | null;
  /** Entries a file-tool delete removes (step 20); null when unknown or not a delete. */
  deleteCount: number | null;
  /** A recursive `delete_path`: its directory targets are counted (step 20). */
  recursiveDelete: boolean;
  /** Step 16, from the owning policy table (L11, L12). */
  protectedRecord: {
    reason: 'protected_record' | 'pin_request';
    external: boolean;
    global: boolean;
  } | null;
  /** Step 10a: a reply in place or an automation recipient-rule send (owners L16, L18). */
  preauthorisedSend: boolean;
  /** The pre-authorised send is a reply in place (step 12 exception with `reply_in_place`). */
  replyInPlace: boolean;
  /** Step 24. */
  grantBorrowed: boolean;
  externalRead: boolean;
  /**
   * An action in a browser or on the screen, judged by L23 §5.5. It has no rule and no first use:
   * both are wider than one site.
   */
  computer?: ComputerFacts;
  /** Step 14 exception: every taint source is this computer session's own observation. */
  computerOwnObservationOnly: boolean;
  /** A write into a materialised skill folder (an instruction file, §5.15 effect 2). */
  skillFolderWrite: boolean;
  /**
   * What a moved folder holds (§5.15): the paths that `isGuardedName` names, as they are after the
   * move. `capped`: there were too many entries to look at.
   */
  placed?: { paths: readonly string[]; capped: boolean };
}

export interface CompiledRule {
  id: string;
  effect: 'allow' | 'ask';
  matcher: RuleMatcher;
  toolName: string | null;
  appliesUnattended: boolean;
  /** Written in the editor of the automation that this run belongs to (§5.14). */
  ofAutomation?: boolean;
}

export interface SandboxFacts {
  /** macOS and Linux targets need a sandbox for `execute` (§5.10). */
  required: boolean;
  active: boolean;
  allowUnsandboxed: boolean;
  /**
   * The target's §5.10 acknowledgement (`unsandboxed_targets.ack_at`). Absent in pure tests:
   * treated as acknowledged.
   */
  acknowledged?: boolean;
}

export interface GrantFacts {
  access: 'off' | 'read' | 'write';
  askFirst: boolean;
  replyInPlace: boolean;
}

/** How the reader of a line gets to the files below a folder (§5.7.3 glob rule). */
export interface ScanHow {
  /** By a wildcard: a link to a file counts, and a name like `--pre=x` is an option. */
  glob?: boolean;
  /** What the wildcard names below that folder, one part for each level. */
  parts?: readonly string[];
  /** It follows links to folders. */
  follow?: boolean;
}

export interface PolicyContext {
  killEngaged: boolean;
  mode: EffectiveMode;
  unattended: boolean;
  taint: TaintState;
  flags: { send: boolean; spend: boolean; delete: boolean; publish: boolean };
  restrictToOutputDir: boolean;
  scope: ScopeRoots;
  matchEnv: MatchEnv;
  outputDir: string;
  storageFull: boolean;
  sandbox: SandboxFacts;
  /** The integration grant the tool goes through; null for native tools. */
  grant: GrantFacts | null;
  /** Rules that apply to this run: every `ask` rule, and `allow` rules only when usable. */
  rules: readonly CompiledRule[];
  firstUseRecorded(toolName: string, cls: ToolClass): boolean;
  recipientKnown(recipient: Recipient): boolean;
  /** §5.15 effect 3: the exact URL appeared in a search result or a user message of the root run. */
  urlFree(url: string): boolean;
  /** Entries under a directory, by `lstat`, stopping past `limit`. */
  countEntries(path: string, limit: number): number;
  /** Whether a sensitive-pattern file exists under `path` (§5.7.3 glob rule, 10,000 entries). */
  sensitiveUnder(path: string, how?: ScanHow): 'none' | 'found' | 'over_cap';
  /**
   * The entries below a folder, for what a line moves (§5.15). None for a file, for a folder of a
   * host and for one with too many: the line is `execute` in any case.
   */
  namesUnder?(path: string): readonly string[];
  /** The branches and tags of the repository around a folder of this computer (§5.7.4). */
  gitRefs?: (folder: string) => GitRefs | null;
  /**
   * The realpath of an absolute path (deepest existing ancestor, then the rest), for shell
   * operands (adv-m3 #8). Absent: lexical (pure tests over fake paths).
   */
  realpath?: (abs: string) => string;
}

export interface Evaluation {
  decision: 'allow' | 'ask' | 'deny';
  reasons: ReasonCode[];
  ruleId: string | null;
  alwaysOffered: boolean;
  proposedRule: RuleFields | null;
  /** "Allow for this session" is a possible answer (L23 §5.5). */
  sessionOffered: boolean;
  /** The classes after read-only classification and the additions of §5.7.4 and §5.15. */
  classes: ToolClass[];
  /** Exact targets for policy evaluation. The card builder redacts each before clipping. */
  targets: string[];
}
