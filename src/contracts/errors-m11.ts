/** Errors of updates, removal and the export of diagnostics (L29 §3). */
const no = { retryable: false } as const;
const yes = { retryable: true } as const;

export const M11_ERROR_CATALOGUE = {
  /** The folder could not be written. Nothing half-made stays there. */
  'app.export_failed': yes,
  /** `params.count`: runs that would be stopped. */
  'app.runs_active': no,
  /** The checked version could not replace this one: rights, or a file that another program holds. */
  'update.install_failed': yes,
  /** The feed or a download did not answer. */
  'update.network': yes,
  /** There is no copy from before the update, or it is of another version than the one shown. */
  'update.no_recovery': no,
  'update.not_available': no,
  'update.not_ready': no,
  /** A build of the source code never asks. */
  'update.off': no,
  /** A wrong signature or hash, or a feed that is older than one that was accepted. */
  'update.verify_failed': no,
  'update.wrong_mode': no,
} as const;
