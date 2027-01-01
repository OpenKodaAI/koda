/** Errors of reports and the status bar (L21 §3, §6; L22 §3, §6). */
export const M8_ERROR_CATALOGUE = {
  /** The port closed or never belonged to Koda's terminals and agents. */
  'status.port_not_listed': { retryable: false },
  /** The agent, model, project or connection is unknown, or the subject of a cost is not one id. */
  'usage.invalid_filter': { retryable: false },
  'usage.not_found': { retryable: false },
  /** A report that took longer than 5 seconds. */
  'usage.report_timeout': { retryable: true },
} as const;
