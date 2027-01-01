/** The searchable map of every setting row: which section and group it lives in. */

export type SettingsSectionId =
  | 'profile'
  | 'general'
  | 'computer'
  | 'appearance'
  | 'language'
  | 'notifications'
  | 'shortcuts'
  | 'providers'
  | 'integrations'
  | 'agents'
  | 'tasks'
  | 'automations'
  | 'memory'
  | 'safety'
  | 'remote'
  | 'hosts'
  | 'git'
  | 'labs'
  | 'privacy'
  | 'about';

/** The list of sections, in the groups that people look for them in. */
export const settingsNavGroups = [
  {
    id: 'you',
    sections: ['general', 'appearance', 'language', 'notifications', 'shortcuts', 'profile'],
  },
  { id: 'team', sections: ['agents', 'safety', 'computer', 'memory', 'tasks', 'automations'] },
  { id: 'connections', sections: ['providers', 'labs', 'integrations', 'git', 'hosts', 'remote'] },
  { id: 'koda', sections: ['privacy', 'about'] },
] as const satisfies readonly { id: string; sections: readonly SettingsSectionId[] }[];

export const settingsSections: SettingsSectionId[] = settingsNavGroups.flatMap(
  (group): readonly SettingsSectionId[] => group.sections,
);

export function isSectionId(value: string | undefined): value is SettingsSectionId {
  return settingsSections.includes(value as SettingsSectionId);
}

export interface SettingEntry {
  /** Row id; its texts live at `rows.<id>.label` / `rows.<id>.description`. */
  id: string;
  section: SettingsSectionId;
  /** Group id; its title lives at `groups.<group>`. */
  group: string;
}

const rows = (section: SettingsSectionId, group: string, ids: string[]): SettingEntry[] =>
  ids.map((id) => ({ id, section, group }));

export const settingsIndex: SettingEntry[] = [
  ...rows('profile', 'localProfile', ['displayName', 'localEmail', 'profilePhoto']),
  ...rows('general', 'earlier', ['previousSettings']),
  ...rows('general', 'startup', ['launchAtLogin', 'landingPage']),
  ...rows('general', 'conversations', ['sendWith', 'confirmClose', 'permissionMode']),
  ...rows('general', 'workspace', ['workspaceFolder']),
  ...rows('computer', 'computerBrowser', ['browserEnabled', 'browserEngine', 'browserHeadless']),
  ...rows('computer', 'browserLimits', [
    'browserIdleMinutes',
    'browserMaxMinutes',
    'takeOverMinutes',
    'framesRetentionDays',
  ]),
  ...rows('computer', 'computerScreen', [
    'desktopEnabled',
    'permissionScreen',
    'permissionAccessibility',
    'uinputOptIn',
  ]),
  ...rows('computer', 'screenLimits', [
    'desktopMaxMinutes',
    'desktopMaxActions',
    'desktopTypeDelay',
  ]),
  ...rows('computer', 'browserProfiles', ['browserProfiles']),
  ...rows('computer', 'signIns', ['signIns']),
  ...rows('appearance', 'theme', ['theme']),
  ...rows('appearance', 'layout', ['density', 'fontSize', 'chatWidth']),
  ...rows('appearance', 'motion', ['animateMascots', 'reduceMotion']),
  ...rows('appearance', 'statusBar', ['usageDisplay', 'statusBarDetail']),
  ...rows('language', 'language', ['language', 'dateFormat', 'timeFormat', 'timezone']),
  ...rows('notifications', 'events', ['needsYou', 'finished', 'failed', 'mentions']),
  ...rows('notifications', 'delivery', ['sounds', 'doNotDisturb', 'badge']),
  ...rows('notifications', 'escalation', ['escalateAfterMinutes', 'idleSeconds']),
  ...rows('providers', 'providers', ['providersList']),
  ...rows('providers', 'providerNetwork', [
    'maxRetries',
    'testTimeoutSeconds',
    'catalogueRefreshHours',
  ]),
  ...rows('integrations', 'integrations', ['integrationsList', 'mcpApps']),
  ...rows('integrations', 'mcpRuntimes', ['mcpRuntimes']),
  ...rows('agents', 'runs', ['workspaceLead', 'globalLimit', 'autoResume']),
  ...rows('agents', 'agentTools', ['deferThresholdTokens', 'trashRetentionDays']),
  ...rows('agents', 'channelLimits', [
    'assignmentsPerRequest',
    'activePerConversation',
    'channelMaxDepth',
    'delegatesPerRun',
  ]),
  ...rows('agents', 'archivedAgents', ['archivedAgents']),
  ...rows('tasks', 'taskSources', ['taskSources']),
  ...rows('automations', 'automationLimits', ['maxRunsPerHour', 'autoPauseAfter', 'wakeToRun']),
  ...rows('automations', 'automationEvents', ['eventPollSeconds', 'reconcileMinutes']),
  ...rows('automations', 'automationWebhooks', [
    'webhookBaseUrl',
    'webhookPort',
    'relayWebhooks',
    'subscriptions',
  ]),
  ...rows('remote', 'remoteAccess', [
    'remoteEnabled',
    'remoteReach',
    'remotePublicOrigin',
    'remoteClientHeader',
    'remoteRelayUrl',
    'remotePort',
    'remoteCertificate',
    'remoteKeepAwake',
  ]),
  ...rows('remote', 'remoteDevices', ['deviceLifetime', 'remoteDeviceList']),
  ...rows('hosts', 'sshHosts', ['sshHosts', 'hostAutonomy']),
  ...rows('hosts', 'hostTimes', [
    'maxOfflineHours',
    'coreIdleExitHours',
    'sessionRetentionDays',
    'watchPollSeconds',
  ]),
  ...rows('hosts', 'owedHosts', ['owedHosts']),
  ...rows('memory', 'memorySearch', ['searchMode', 'localSearch', 'providerSearch']),
  ...rows('memory', 'reading', ['ocr', 'consolidate']),
  ...rows('safety', 'killSwitch', ['killSwitch']),
  ...rows('safety', 'integrity', ['integrityReview']),
  ...rows('safety', 'guardrailRules', ['guardrailRules']),
  ...rows('safety', 'egressHosts', ['egressHosts']),
  ...rows('safety', 'trustedFolders', ['trustedFolders']),
  ...rows('safety', 'safetyBudgets', ['runBudget', 'agentDayBudget', 'agentBudgets']),
  ...rows('safety', 'approvalExpiry', [
    'attendedMinutes',
    'unattendedMinutes',
    'remoteCallMinutes',
  ]),
  ...rows('safety', 'runLimits', [
    'unattendedWallMinutes',
    'identicalCalls',
    'repeatedCallResults',
    'consecutiveFailures',
    'maxChainDepth',
    'maxSystemStarts',
  ]),
  ...rows('safety', 'sandbox', ['sandboxState', 'sandboxReadExtra', 'denylistExtra']),
  ...rows('safety', 'decisionLog', ['decisionLog', 'auditRetentionDays']),
  ...rows('git', 'profiles', ['gitProfiles']),
  ...rows('git', 'commits', ['branchPrefix', 'coAuthor', 'draftPrs']),
  ...rows('git', 'folders', [
    'projectsFolder',
    'worktreePath',
    'autoCleanupWorktrees',
    'autoFetch',
    'terminalScrollback',
  ]),
  ...rows('labs', 'agentRuntimes', ['agentClis']),
  ...rows('labs', 'runtimeLimits', ['maxProcesses', 'idleProcessMinutes', 'turnCapMinutes']),
  ...rows('privacy', 'diagnostics', [
    'crashReports',
    'crashAddress',
    'exportDiagnostics',
    'crashFolder',
  ]),
  ...rows('privacy', 'storage', ['dataFolder', 'exportData']),
  ...rows('privacy', 'maintenance', [
    'recountStorage',
    'clearCache',
    'workspaceLimit',
    'usageRetentionDays',
    'catalogueNetwork',
    'checkData',
    'rebuildLists',
  ]),
  ...rows('privacy', 'vault', ['vaultProtection', 'vaultRecovery', 'vaultRekey']),
  ...rows('privacy', 'imageHosts', ['remoteImages']),
  ...rows('privacy', 'securityLog', ['securityLog']),
  ...rows('privacy', 'backups', [
    'automaticBackups',
    'backupRetention',
    'backupNow',
    'addAgents',
    'importReport',
  ]),
  ...rows('privacy', 'danger', ['clearMemory', 'deleteAll', 'removeKoda']),
  ...rows('about', 'updates', [
    'checkUpdates',
    'autoUpdates',
    'updateChannel',
    'buildDetails',
    'logsFolder',
    'changelog',
    'licenses',
    'notices',
    'github',
  ]),
];

/** Lowercase without accents, so "notificacoes" finds "Notificações". */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

/**
 * Ids of the rows whose label, description, group or section title contain every word of the
 * query. `translate` maps an i18n key to text in the current language.
 */
export function filterSettings(
  entries: SettingEntry[],
  query: string,
  translate: (key: string) => string,
): Set<string> {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return new Set(entries.map((e) => e.id));
  return new Set(
    entries
      .filter((entry) => {
        const haystack = normalize(
          [
            translate(`rows.${entry.id}.label`),
            translate(`rows.${entry.id}.description`),
            translate(`groups.${entry.group}`),
            translate(`sections.${entry.section}`),
          ].join(' '),
        );
        return words.every((word) => haystack.includes(word));
      })
      .map((entry) => entry.id),
  );
}
