/** Errors of the browser and of computer use (L23 §3, §5, §6). Most of them the model reads. */
export const M9_ERROR_CATALOGUE = {
  'browser.crashed': { retryable: true },
  'browser.credential_origin_mismatch': { retryable: false },
  /** `params.maxBytes`: the largest file L14 accepts. */
  'browser.download_too_large': { retryable: false },
  'browser.download_failed': { retryable: true },
  /** The page holds a value of the vault until it closes or leaves its origin. */
  'browser.filled_page_copy': { retryable: false },
  /** The page did not load or the element did not answer. `params.reason`. */
  'browser.page_failed': { retryable: true },
  'browser.profile_builtin': { retryable: false },
  'browser.profile_in_use': { retryable: false },
  /** A browser that Koda did not start has the folder. */
  'browser.profile_locked': { retryable: true },
  'browser.profile_name_taken': { retryable: false },
  'browser.profile_not_found': { retryable: false },
  /** The reference belongs to an older snapshot or to another page (R4450). */
  'browser.stale_ref': { retryable: false },
  /** One run holds at most four pages. */
  'browser.too_many_pages': { retryable: false },
  /** `params.host`: refused by its address or its scheme. */
  'browser.url_blocked': { retryable: false },
  /** Three browsers are open, or another run has the screen. The engine holds the run (L06 §4.4). */
  'computer.busy': { retryable: true },
  'computer.capture_timeout': { retryable: true },
  /** Browser or desktop use is off in the settings, or three drivers died in ten minutes. */
  'computer.disabled': { retryable: false },
  'computer.driver_failed': { retryable: true },
  'computer.ended': { retryable: false },
  'computer.hotkey_unavailable': { retryable: false },
  /** `params.reason`: `download`, `checksum`, `unpack`, `launch` or `unavailable`. */
  'computer.install_failed': { retryable: false },
  'computer.not_found': { retryable: false },
  'computer.not_paused': { retryable: false },
  'computer.not_taken_over': { retryable: false },
  'computer.out_of_bounds': { retryable: false },
  'computer.paused': { retryable: false },
  'computer.permission_missing': { retryable: false },
  'computer.permission_stale': { retryable: false },
  'computer.secret_not_on_host': { retryable: false },
  'computer.self_target': { retryable: false },
  'computer.taken_over': { retryable: false },
  'computer.target_elevated': { retryable: false },
  'computer.unattended_denied': { retryable: false },
  'computer.unsupported': { retryable: false },
} as const;
