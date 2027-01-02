import type { ProjectAccess } from '../../code';
import { KodaError } from '../../kernel';
import { homedir } from 'node:os';
import type { EffectiveMode } from '@koda/contracts/entities/guardrails';
import {
  builtInDenylist,
  createGuardrailsPolicy,
  createRunRules,
  expandDenyEntries,
  realpathAll,
  scopeOf,
  type CoveredRows,
  type DenyEnv,
  type DenyPlatform,
  type GuardrailsPolicy,
  type PolicyEnvironment,
  type RunFactsSource,
  type RunPolicyFacts,
  type ToolClassesSource,
} from '../../guardrails';
import type { Secrets } from '../../secrets';
import { chosenMode } from '../../engine';
import { extractUrls } from '../../tools';
import type { GuardrailsPolicyFacade } from '../routes/guardrails';
import { agentStorage } from './agent-scope';
import type { ChatModes } from './chat-modes';
import { runtimeParticipant } from './m6-runtime-member';
import type { CoveredSigning } from './covered';
import type { HostGroundService } from './m10-host-ground';
import { nextRunRow } from './m10-next-run';
import { modeOfRun } from './run-mode';
import type { Kernel } from './types';

/**
 * Step 6 of the M3 breakdown §2.5 (L09, package G): the policy module over the kernel, M's row
 * MAC (`compose/covered.ts`) and the run facts of the runs, agents and conversations tables. The
 * environment (A's kill switch, P's sandbox, M's integrity) and T's registry are injected by
 * `compose.ts`, read late where their owner is composed after G.
 */

const MODES: readonly EffectiveMode[] = ['plan', 'ask', 'auto-edit', 'full-access'];
const asMode = (value: unknown, fallback: EffectiveMode): EffectiveMode =>
  MODES.includes(value as EffectiveMode) ? (value as EffectiveMode) : fallback;

/**
 * M's protocol (L03 §5.14). Any throw from the vault is a refusal: nothing unsigned applies. G
 * signs after writing the row; the canonical bytes are recomputed from the stored row and its
 * `COVERED_ROWS` entry (`compose/covered.ts`), so G's own column list never diverges from M's.
 */
export function coveredRowsOf(vault: Secrets['vault'], signing: CoveredSigning): CoveredRows {
  return {
    unlocked: () => vault.state() === 'unlocked',
    prepare: (changes) => vault.prepareCovered(changes),
    sign: (table, key, _canonical, tx, ticket) => signing.signStored(tx, table, key, ticket),
    verify: (table, key) => holds(signing, table, key),
    apply: (tx, ticket) => vault.applyCovered(tx, ticket),
    revoke: (tx, table, key, by) => vault.revokeCovered(tx, table, key, by),
    missing: (table) => signing.missing(table),
  };
}

/**
 * True when the stored row under `key` applies as stored (adv-m3 tools #2): M reads it as it is,
 * verified (MAC and version, overlay applied) — or, while locked, it equals its reset (a seeded
 * egress default on the compiled list). A row that fails reads as its reset, which differs.
 */
function holds(signing: CoveredSigning, table: string, key: string): boolean {
  try {
    const entry = signing.registry.get(table);
    const stored = signing.stored(table, key);
    if (!entry || stored === undefined) return false;
    const seen = signing.effective(table, key);
    return seen != null && entry.columns.every((c) => (seen[c] ?? null) === (stored[c] ?? null));
  } catch {
    return false; // nothing unverified applies (fails closed)
  }
}

export interface FactsRow {
  automation_id?: string | null;
  instruction?: string | null;
  conversation_id: string;
  worktree_id: string | null;
  run_id: string | null;
  root_run_id: string | null;
  session_id: string;
  agent_id: string;
  unattended: number | null;
  initiating_principal: string | null;
  instruction_source: string | null;
  run_mode: string | null;
  mode_cap: string | null;
  mode_cap_from: string | null;
  perm_mode: string;
  perm_send: number;
  perm_spend: number;
  perm_delete: number;
  perm_publish: number;
  output_dir: string;
  restrict_to_output_dir: number;
  runtime: string | null;
  host_id: string | null;
}

/** What a person chose for a chat, and what they accepted of its CLI (`chat-modes.ts`). */
export interface RunModes extends Pick<ChatModes, 'allowed'> {
  acknowledged(agentId: string, sessionId: string): boolean;
}

/** Everything a trigger, a precheck or an earlier run brought is inside such an envelope. */
const FROM_ELSEWHERE =
  /<untrusted_content id="([0-9a-f]+)"[\s\S]*?(?:<\/untrusted_content id="\1">|$)/g;

/**
 * The URLs that the person wrote in the instruction, as this run got it: a later edit of the
 * automation changes nothing for a run that has started (L09 §5.14).
 */
const ownUrls = (row: FactsRow): string[] =>
  row.instruction_source === 'owner'
    ? extractUrls((row.instruction ?? '').replace(FROM_ELSEWHERE, ' '))
    : [];

const AGENT_COLUMNS = `a.id AS agent_id, a.perm_mode, a.perm_send, a.perm_spend, a.perm_delete, a.perm_publish,
  a.output_dir, a.restrict_to_output_dir`;

/**
 * Run facts from the runs, agents and conversations tables (owners: S, L10, L06). `agentMacValid`
 * is M's verification of the agent's `perm_mac` (L03 §5.14); an agent whose row does not verify
 * is not trusted above `ask`.
 */
export function runFactsOverDb(
  k: Kernel,
  agentMacValid: (agentId: string) => boolean = () => false,
  /**
   * M's read of the agent's covered columns (overlay applied, verified or narrowed; adv-m3 tools
   * #2, #11): a narrowing made while locked (a lower mode, a flag off) applies at once.
   */
  agentCovered?: (agentId: string) => Record<string, string | number | null> | null | undefined,
  sessionTarget?: ProjectAccess['sessionTarget'],
  hosts?: () => Pick<HostGroundService, 'folders'>,
  modes: RunModes = { allowed: (_chat, _agent, own) => own, acknowledged: () => false },
) {
  const extraDirs = (agentId: string) =>
    k.db.conn
      .prepare('SELECT path, access FROM agent_extra_dirs WHERE agent_id = ?')
      .all(agentId) as {
      path: string;
      access: 'read' | 'write';
    }[];
  /** A folder of this computer means nothing on a host, so its own take their place (R4683). */
  function onHost(row: FactsRow, outputDir: string) {
    if (row.host_id === null) return {};
    if (!hosts) throw new KodaError('host.not_found');
    const agent = { id: row.agent_id, outputDir };
    return { ...hosts().folders(row.host_id, agent, row.run_id), extraDirs: [] };
  }
  const toFacts = (row: FactsRow): RunPolicyFacts => {
    // An agent row that does not verify now (adv-m3 tools #2) grants no flag: the narrower of
    // found and the L10 defaults (every flag 0); its mode is capped at `ask` by `agent_verified`.
    const valid = agentMacValid(row.agent_id);
    const checkout = row.worktree_id ? sessionTarget?.(row.worktree_id) : undefined;
    if (
      row.worktree_id !== null &&
      (!checkout || checkout.worktreeId !== row.worktree_id || checkout.hostId !== row.host_id)
    )
      throw new KodaError('code.worktree_not_found');
    const covered = agentCovered?.(row.agent_id);
    const value = (column: keyof FactsRow) =>
      !agentCovered ? row[column] : (covered?.[column] ?? null);
    const flag = (column: keyof FactsRow) => valid && value(column) === 1;
    const agentMode = asMode(value('perm_mode'), 'ask');
    const chosen = chosenMode(k.db.conn, row.conversation_id, row.agent_id)?.mode ?? agentMode;
    const started = row.run_mode === null ? null : asMode(row.run_mode, 'ask');
    const storage = agentCovered
      ? agentStorage(k, row.agent_id, covered)
      : {
          restrictToOutputDir: row.restrict_to_output_dir !== 0,
          outputDir: row.output_dir,
          extraDirs: extraDirs(row.agent_id),
        };
    return {
      conversationId: row.conversation_id,
      runId: row.run_id,
      rootRunId: row.root_run_id,
      sessionId: row.session_id,
      agentId: row.agent_id,
      unattended: row.unattended === 1,
      // Unknown values read as the strictest (adv-m3 guardrails #15): a device principal (capped
      // at `auto-edit`) and an external instruction source (capped at `ask`).
      principal: row.initiating_principal ?? 'device:unknown',
      instructionSource:
        row.instruction_source === 'owner' || row.instruction_source === 'agent'
          ? row.instruction_source
          : 'external',
      conversationMode: modeOfRun(row, started, chosen, modes.acknowledged),
      // Its own, or what the person allowed it in this chat and signed (ADR 0208).
      agentMode: valid ? modes.allowed(row.conversation_id, row.agent_id, agentMode) : agentMode,
      agentMacValid: valid,
      delegationCap: row.mode_cap_from === 'delegation' ? asMode(row.mode_cap, 'ask') : null,
      originModeCap: row.mode_cap_from === 'origin' ? asMode(row.mode_cap, 'ask') : null,
      runtime: row.runtime ?? 'native',
      hostId: row.host_id,
      flags: {
        send: flag('perm_send'),
        spend: flag('perm_spend'),
        delete: flag('perm_delete'),
        publish: flag('perm_publish'),
      },
      ...storage,
      worktree: checkout?.root ?? null,
      repoRoot: checkout?.mainRoot ?? null,
      ...(checkout ? { worktreeId: checkout.worktreeId } : {}),
      ...(row.automation_id ? { automation: { id: row.automation_id, urls: ownUrls(row) } } : {}),
      tempDir: row.run_id === null ? null : k.runTemp.of(row.run_id),
      ...onHost(row, storage.outputDir),
    };
  };
  const nextRow = nextRunRow(k.db, AGENT_COLUMNS);
  return {
    forRun(runId) {
      const row =
        (k.db.conn
          .prepare(
            `SELECT r.id AS run_id, r.conversation_id, r.root_run_id, r.session_id, r.unattended, r.initiating_principal,
             r.instruction_source, r.permission_mode AS run_mode, r.mode_cap, r.mode_cap_from,
             r.runtime, r.host_id, t.id AS automation_id,
             m.text AS instruction,
             c.worktree_id, ${AGENT_COLUMNS}
           FROM runs r JOIN agents a ON a.id = r.agent_id JOIN conversations c ON c.id = r.conversation_id
             LEFT JOIN automation_runs o ON o.id = r.automation_run_id
             LEFT JOIN automations t ON t.id = o.automation_id
             LEFT JOIN messages m ON m.id = r.input_message_id
           WHERE r.id = ?`,
          )
          .get(runId) as FactsRow | undefined) ?? nextRow(runId);
      return row ? toFacts(row) : null;
    },
    forSession(sessionId, agentId?: string) {
      // Session-only policy calls still describe the lead, including historical sessions.
      const member = agentId ?? null;
      const row = k.db.conn
        .prepare(
          `SELECT NULL AS run_id, s.conversation_id, NULL AS root_run_id, s.id AS session_id, 0 AS unattended,
             'local-desktop' AS initiating_principal, 'owner' AS instruction_source, NULL AS run_mode,
             NULL AS mode_cap, NULL AS mode_cap_from,
             (SELECT runtime FROM runs WHERE session_id = s.id AND agent_id = a.id
               ORDER BY rowid DESC LIMIT 1) AS runtime, s.host_id, c.worktree_id, ${AGENT_COLUMNS}
           FROM sessions s JOIN conversations c ON c.id = s.conversation_id
             JOIN agents a ON a.id = coalesce(?,c.lead_agent_id)
           WHERE s.id = ? AND (? IS NULL OR
             (c.active_session_id=s.id AND s.status='active' AND c.deleted_at IS NULL
               AND c.status='active' AND a.state='active' AND ${runtimeParticipant}))`,
        )
        .get(member, sessionId, member) as FactsRow | undefined;
      return row ? toFacts(row) : null;
    },
    agentRuntime(agentId) {
      // Agents carry no runtime column: the runtime of the agent's latest run, else native.
      const row = k.db.conn
        .prepare(
          `SELECT (SELECT runtime FROM runs WHERE agent_id = a.id ORDER BY rowid DESC LIMIT 1) AS runtime
           FROM agents a WHERE a.id = ?`,
        )
        .get(agentId) as { runtime: string | null } | undefined;
      return row ? (row.runtime ?? 'native') : undefined;
    },
  } satisfies RunFactsSource;
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

const platformOf = (): DenyPlatform =>
  process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux';

interface DenylistInput {
  home: string;
  platform: DenyPlatform;
  dataDir: string;
  extra: () => string[];
  env?: DenyEnv;
}

/**
 * G's built-in denylist plus `guardrails.denylistExtra` (L09 §5.9): the file tools' checks and
 * P's sandbox profile read the same list (security rule 1, "the denylist applies … inside the
 * sandbox profile").
 */
/** The entries that a person added, as they wrote them. */
export const addedDenyEntries = (k: Pick<Kernel, 'settings'>) => (): string[] =>
  stringList(k.settings.get('guardrails.denylistExtra'));

const homeOf = (k: Kernel) => k.ports.osUser.homeDir ?? homedir();
const thisMachine = (k: Kernel, home: string): DenylistInput => ({
  home,
  platform: platformOf(),
  dataDir: k.config.dataDir,
  extra: addedDenyEntries(k),
  // Redirected configuration roots (adv-m3 guardrails #25).
  env: {
    XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'],
    XDG_DATA_HOME: process.env['XDG_DATA_HOME'],
    APPDATA: process.env['APPDATA'],
    LOCALAPPDATA: process.env['LOCALAPPDATA'],
  },
});

export const machineDenylist = (k: Kernel): (() => string[]) =>
  denylistOf(thisMachine(k, homeOf(k)));

/** The same entries before a link was followed: the sandbox holds the links in them (R5346). */
export function writtenDenylist(k: Kernel, home = homeOf(k)): () => string[] {
  const { platform, dataDir, env, extra } = thisMachine(k, home);
  const builtIn = builtInDenylist(home, platform, dataDir, env);
  return () => [...builtIn, ...expandDenyEntries(extra(), home)];
}

/**
 * The list is re-resolved on every read (each decision and each sandbox profile), not once at
 * boot: a credential directory replaced by a symlink after boot (`~/.ssh` → elsewhere) is denied
 * at its new target at once. Resolving the ~50 built-in entries costs about 0.6 ms (measured at
 * M3 closing), far below a tool decision; a cache would reopen the window it closes (R127).
 */
export function denylistOf(input: DenylistInput): () => string[] {
  const builtIn = builtInDenylist(input.home, input.platform, input.dataDir, input.env ?? {});
  // User entries are realpathed like the built-in ones (§5.9 step 3 compares realpaths): an
  // entry under a symlinked or short-named ancestor would otherwise never match.
  return () => [
    ...realpathAll(builtIn),
    ...realpathAll(expandDenyEntries(input.extra(), input.home)),
  ];
}

export interface GuardrailsDeps {
  /** What is known of the hosts. They are built later. */
  hosts?: () => Pick<HostGroundService, 'folders' | 'machine'>;
  sessionTarget?: ProjectAccess['sessionTarget'];
  secrets: Secrets;
  signing: CoveredSigning;
  denylist: () => string[];
  /** Kill switch (A), sandbox (P) and integrity (M), each read late. */
  env: PolicyEnvironment;
  modes: RunModes;
  /** T's registry (`explain`, dynamic shell classes). */
  tools: ToolClassesSource;
}

export function buildGuardrails(k: Kernel, deps: GuardrailsDeps) {
  const home = k.ports.osUser.homeDir ?? homedir();
  const platform = platformOf();
  const machine = {
    home,
    caseInsensitive: platform !== 'linux',
    denylist: deps.denylist,
    vaultUnlocked: () => deps.secrets.vault.state() === 'unlocked',
  };
  function hostMachine(id: string) {
    if (!deps.hosts) throw new KodaError('host.not_found');
    return deps.hosts().machine(id);
  }
  const readAgent = (id: string) => deps.signing.effective('agents', id);
  const runs = runFactsOverDb(
    k,
    (id) => deps.signing.verifyStored('agents', id),
    readAgent,
    deps.sessionTarget,
    deps.hosts,
    deps.modes,
  );
  const policy: GuardrailsPolicy = createGuardrailsPolicy({
    redactor: deps.secrets.redactor,
    db: k.db,
    feed: k.feed,
    events: k.events,
    clock: k.clock,
    ids: k.ids,
    covered: coveredRowsOf(deps.secrets.vault, deps.signing),
    machine,
    hostMachine,
    env: deps.env,
    runs,
    tools: deps.tools,
    ...(k.config.hostNamespace === undefined ? {} : { runRules: createRunRules(k.db) }),
    shellTarget: platform === 'win32' ? 'win32' : 'posix',
    auditRetentionDays: () => {
      const days = k.settings.get('guardrails.auditRetentionDays');
      return typeof days === 'number' ? days : 90;
    },
  });
  // The daily audit prune (§5.17) is background work: not in safe mode (L01 §5.3).
  if (!k.config.safeMode) policy.start();
  return {
    runs,
    policy,
    facade: guardrailsFacade(policy),
    leavesOut: (runId: string) => policy.guardrails.leavesOut(runId),
    outputDir: (id: string) => agentStorage(k, id, readAgent(id)).outputDir,
    scope(runId: string, sessionId: string, agentId: string) {
      const facts = runs.forRun(runId);
      if (!facts || facts.agentId !== agentId || facts.sessionId !== sessionId) return null;
      const { hostId } = facts;
      const scope = scopeOf(facts, hostId === null ? machine : hostMachine(hostId));
      return {
        ...scope,
        hostId,
        outputDir: facts.outputDir,
        tempDir: facts.tempDir,
        ...(facts.instructionSource !== 'external' && facts.worktreeId
          ? { worktreeId: facts.worktreeId }
          : {}),
      };
    },
  };
}

export function guardrailsFacade(p: GuardrailsPolicy): GuardrailsPolicyFacade {
  return {
    rules: (input) => p.rules.list(input),
    egress: (input) => p.egress.list(input),
    enforcement: (agentId, hostId, sessionId) =>
      p.guardrails.enforcement(agentId, hostId, sessionId),
    explain: (sessionId, toolName, args) => p.guardrails.explain(sessionId, toolName, args),
    audit: (input) => p.audit.list(input),
    createRule: (rule, by) => p.rules.create(rule, by),
    updateRule: (ruleId, rule, by) => p.rules.update(ruleId, rule, by),
    deleteRule: (ruleId, by) => p.rules.remove(ruleId, by),
    confirmRule: (ruleId, accept, by) => p.rules.confirm(ruleId, accept, by),
    addEgressHost: (input, by) => p.egress.add(input, by),
    removeEgressHost: (input, by) => p.egress.remove(input, by),
    clearFileTaint: (path, hostId, by) => p.taint.clearFileTaint(path, hostId ?? null, by),
  };
}
