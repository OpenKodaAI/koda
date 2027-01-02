import { SETTINGS_REGISTRY, type WorkspaceSettingKey } from '@koda/contracts/settings';
import type { WriteTx } from '../db';
import { canonical } from './store';

type Conn = WriteTx['conn'];

/**
 * What an import does with the value that an archive has for a setting (L02 §5.10):
 * - `keep`: how the person likes to work, or a limit. It sends nothing and names no place.
 * - `reset`: it sends, listens, wakes or controls this computer, names an address or an update
 *   channel, or stands for a yes that somebody said on another computer. The default applies.
 * - `here`: it is about a place of this computer, which keeps what it had.
 * - `permission`: nothing wider than the default.
 * - `covered`: L03 §5.14 narrows and signs it.
 *
 * Every key is here: a new setting does not compile, and fails its test, before somebody decided.
 */
export type ImportRule = 'keep' | 'reset' | 'here' | 'permission' | 'covered';

export const IMPORT_RULES = {
  agentLocale: 'keep',
  launchAtLogin: 'here',
  confirmClose: 'keep',
  // A choice about the power of one machine.
  keepAwake: 'here',
  permissionMode: 'permission',
  workspaceFolder: 'here',
  'workspace.leadAgentId': 'keep',
  timezone: 'keep',
  'notifications.needsYou': 'keep',
  'notifications.finished': 'keep',
  'notifications.failed': 'keep',
  'notifications.mentions': 'keep',
  'notifications.sounds': 'keep',
  'notifications.doNotDisturb': 'keep',
  'notifications.badge': 'keep',
  'notifications.escalateAfterMinutes': 'keep',
  'notifications.idleSeconds': 'keep',
  'git.branchPrefix': 'keep',
  'git.autoFetch': 'keep',
  'git.worktreePath': 'here',
  'git.projectsFolder': 'here',
  // It deletes folders of this computer without a question.
  'git.autoCleanupWorktrees': 'reset',
  'git.coAuthor': 'keep',
  'git.draftPrs': 'keep',
  'terminal.scrollback': 'keep',
  'updates.auto': 'keep',
  'updates.channel': 'reset',
  'backup.auto': 'keep',
  'backup.keep': 'keep',
  'storage.workspaceLimitBytes': 'keep',
  'onboarding.completedAt': 'keep',
  'onboarding.skipped': 'keep',
  'providers.maxRetries': 'keep',
  'providers.testTimeoutSeconds': 'keep',
  'catalogue.refreshHours': 'keep',
  // On by default: an archive can only turn it off, as with `updates.auto`.
  'catalogue.networkRefresh': 'keep',
  // Each stands for a disclosure that is deleted as well (L05 §2.4).
  'runtimes.claudeCli': 'reset',
  'runtimes.codex': 'reset',
  'runtimes.copilot': 'reset',
  'runtimes.grokBuild': 'reset',
  'runtimes.antigravity': 'reset',
  'runtimes.mistralVibe': 'reset',
  'runtimes.kimiCode': 'reset',
  'runtimes.qwenCode': 'reset',
  'runtimes.minimaxCode': 'reset',
  'runtimes.openCode': 'reset',
  'runtimes.acpGeneric': 'reset',
  'labs.mcpApps': 'reset',
  'runtimes.maxProcesses': 'keep',
  'runtimes.idleProcessMinutes': 'keep',
  'runtimes.turnCapMinutes': 'keep',
  // It chooses between two programs for a server that needs a new consent first.
  'mcp.runtime.preferManaged': 'keep',
  'runs.globalLimit': 'keep',
  'runs.autoResume': 'keep',
  'tools.deferThresholdTokens': 'keep',
  'tools.trashRetentionDays': 'keep',
  'memory.consolidation': 'keep',
  'memory.embeddingDownloadAccepted': 'reset',
  // It can name a provider, and sends recordings there.
  'voice.dictationWith': 'reset',
  'voice.dictationLanguage': 'keep',
  'automations.maxRunsPerHour': 'keep',
  'automations.autoPauseAfter': 'keep',
  'automations.webhookBaseUrl': 'reset',
  'automations.webhookPort': 'reset',
  'automations.eventPollSeconds': 'keep',
  'automations.reconcileMinutes': 'keep',
  'automations.relayWebhooks': 'reset',
  'automations.wakeToRun': 'reset',
  'channels.everyoneListens': 'keep',
  'channels.assignmentsPerRequest': 'keep',
  'channels.activePerConversation': 'keep',
  'channels.maxDepth': 'keep',
  'channels.delegatesPerRun': 'keep',
  'usage.retentionDays': 'keep',
  'guardrails.limits.unattendedWallMinutes': 'covered',
  'guardrails.limits.identicalCalls': 'covered',
  'guardrails.limits.repeatedCallResults': 'covered',
  'guardrails.limits.consecutiveFailures': 'covered',
  'guardrails.approvalExpiry.attendedMinutes': 'covered',
  'guardrails.approvalExpiry.unattendedMinutes': 'covered',
  'guardrails.approvalExpiry.remoteCallMinutes': 'covered',
  'guardrails.denylistExtra': 'covered',
  'guardrails.sandboxReadExtra': 'covered',
  'guardrails.tasks.maxChainDepth': 'covered',
  'guardrails.tasks.maxSystemStartsPerRootRun': 'covered',
  'guardrails.auditRetentionDays': 'covered',
  'computer.browser.enabled': 'keep',
  'computer.browser.headless': 'keep',
  'computer.browser.engine': 'keep',
  'computer.desktop.enabled': 'reset',
  'computer.frames.retentionDays': 'keep',
  'computer.browser.contextIdleMinutes': 'keep',
  'computer.browser.maxSessionMinutes': 'keep',
  'computer.browser.takeOverMinutes': 'keep',
  'computer.desktop.maxSessionMinutes': 'keep',
  'computer.desktop.maxActions': 'keep',
  'computer.desktop.typeDelayMs': 'keep',
  'computer.desktop.uinputOptIn': 'reset',
  'hosts.maxOfflineHours': 'keep',
  'hosts.coreIdleExitHours': 'keep',
  'hosts.sessionRetentionDays': 'keep',
  'hosts.watchPollSeconds': 'keep',
  'remote.enabled': 'reset',
  'remote.reach': 'reset',
  'remote.port': 'reset',
  'remote.publicOrigin': 'reset',
  'remote.tunnelClientHeader': 'reset',
  'remote.relay.url': 'reset',
  'remote.keepAwake': 'reset',
  'remote.deviceLifetimeDays': 'reset',
  'diagnostics.crashUpload.enabled': 'reset',
  'diagnostics.crashUpload.endpoint': 'reset',
} as const satisfies Record<WorkspaceSettingKey, ImportRule>;

const LABELS = {
  reset: 'storage.import.setting_reset',
  here: 'storage.import.setting_local',
  permission: 'storage.import.covered_reset',
} as const;

/** The values of `permissionMode` that allow no more than its default. */
const NARROW_MODES = ['"plan"', '"ask"'];

const ruleOf = (key: string): ImportRule | undefined =>
  Object.hasOwn(IMPORT_RULES, key) ? IMPORT_RULES[key as WorkspaceSettingKey] : undefined;

/** One spelling for each value. */
const plain = (text: string): string => canonical(JSON.parse(text));

/** The default as stored, or nothing when it depends on the computer. */
function fixedDefault(key: WorkspaceSettingKey): string | undefined {
  const spec = SETTINGS_REGISTRY[key].default;
  return 'value' in spec ? canonical(spec.value) : undefined;
}

/**
 * The settings contribution to `import.sanitize` (L02 §5.10), in the sanitizing transaction. `here`
 * reads the row that this computer has now, before the database of the archive takes its place.
 */
export function settingsImportSanitizer(deps: { here(key: string): unknown; now(): number }) {
  return {
    name: 'settings',
    importOnly: true as const,
    sanitize(conn: Conn): { kind: string; id: string; labelKey: string }[] {
      const table = "select 1 from sqlite_schema where type = 'table' and name = 'settings'";
      if (!conn.prepare(table).get()) return [];
      const remove = conn.prepare('delete from settings where key = ?');
      const put = conn.prepare(
        "insert into settings (key, value, updated_at, updated_by) values (?, ?, ?, 'system')",
      );
      const items: { kind: string; id: string; labelKey: string }[] = [];
      const own = new Map<string, string>();
      for (const [key, rule] of Object.entries(IMPORT_RULES)) {
        const value = rule === 'here' ? deps.here(key) : undefined;
        if (value !== undefined) own.set(key, canonical(value));
      }
      const rows = conn.prepare('select key, value from settings order by key').all() as {
        key: string;
        value: string;
      }[];
      for (const { key, value } of rows) {
        const rule = ruleOf(key);
        if (rule === 'keep' || rule === 'covered') continue;
        if (rule === 'permission' && NARROW_MODES.includes(plain(value))) continue;
        remove.run(key);
        // Nothing reads a key that this version does not know.
        if (rule === undefined) continue;
        const used = own.get(key) ?? fixedDefault(key as WorkspaceSettingKey);
        if (plain(value) !== used)
          items.push({ kind: 'settings', id: key, labelKey: LABELS[rule] });
      }
      for (const [key, value] of own) put.run(key, value, deps.now());
      return items;
    },
  };
}
