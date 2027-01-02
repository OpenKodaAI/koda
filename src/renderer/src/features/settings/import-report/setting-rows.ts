import { settingsIndex } from '../lib/settings-index';

/** The row in Settings of each key that an import does not take from the archive (L02 §5.10). */
export const SETTING_ROWS: Readonly<Record<string, string>> = {
  launchAtLogin: 'launchAtLogin',
  keepAwake: 'keepAwake',
  permissionMode: 'permissionMode',
  workspaceFolder: 'workspaceFolder',
  'git.worktreePath': 'worktreePath',
  'git.projectsFolder': 'projectsFolder',
  'git.autoCleanupWorktrees': 'autoCleanupWorktrees',
  'updates.channel': 'updateChannel',
  'runtimes.claudeCli': 'agentClis',
  'runtimes.codex': 'agentClis',
  'runtimes.copilot': 'agentClis',
  'runtimes.grokBuild': 'agentClis',
  'runtimes.antigravity': 'agentClis',
  'runtimes.mistralVibe': 'agentClis',
  'runtimes.kimiCode': 'agentClis',
  'runtimes.qwenCode': 'agentClis',
  'runtimes.minimaxCode': 'agentClis',
  'runtimes.openCode': 'agentClis',
  'runtimes.acpGeneric': 'agentClis',
  'labs.mcpApps': 'mcpApps',
  'memory.embeddingDownloadAccepted': 'localSearch',
  'voice.dictationWith': 'dictationWith',
  'automations.webhookBaseUrl': 'webhookBaseUrl',
  'automations.webhookPort': 'webhookPort',
  'automations.relayWebhooks': 'relayWebhooks',
  'automations.wakeToRun': 'wakeToRun',
  'computer.desktop.enabled': 'desktopEnabled',
  'computer.desktop.uinputOptIn': 'uinputOptIn',
  'remote.enabled': 'remoteEnabled',
  'remote.reach': 'remoteReach',
  'remote.port': 'remotePort',
  'remote.publicOrigin': 'remotePublicOrigin',
  'remote.tunnelClientHeader': 'remoteClientHeader',
  'remote.relay.url': 'remoteRelayUrl',
  'remote.keepAwake': 'remoteKeepAwake',
  'remote.deviceLifetimeDays': 'deviceLifetime',
  'diagnostics.crashUpload.enabled': 'crashReports',
  'diagnostics.crashUpload.endpoint': 'crashAddress',
};

/** The page with the row of `key`. */
export function pageOfSetting(key: string): string | undefined {
  const row = SETTING_ROWS[key];
  const entry = settingsIndex.find(({ id }) => id === row);
  return entry && `/settings/${entry.section}`;
}
