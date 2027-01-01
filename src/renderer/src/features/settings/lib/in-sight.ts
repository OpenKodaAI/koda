/**
 * The rows whose description a person must read without asking for it: a risk, a cost, something
 * that cannot be undone, or something to do first. Every other description waits behind the mark
 * after its label (R5810). A new row belongs here only for one of those reasons.
 */
export const inSightRows: ReadonlySet<string> = new Set([
  // Widens what agents, apps or other people can do.
  'previousSettings',
  'desktopEnabled',
  'uinputOptIn',
  'mcpApps',
  'updateChannel',
  // Loses something, now or later.
  'crashReports',
  'usageRetentionDays',
  'trashRetentionDays',
  'autoCleanupWorktrees',
  'workspaceLimit',
  'backupNow',
  'clearMemory',
  'deleteAll',
  // Keeps something that people think is gone, or does not protect it.
  'backupRetention',
  'dataFolder',
  // Stops work.
  'killSwitch',
  'maxRunsPerHour',
  // Asks the person for something first.
  'removeKoda',
  'remoteReach',
  'remoteCertificate',
]);
