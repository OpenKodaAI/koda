/** Errors of remote access (L24 §3.3), of hosts (L24b §3.4) and of mirrored usage (L21 §6). */
const no = { retryable: false } as const;
const yes = { retryable: true } as const;

export const M10_ERROR_CATALOGUE = {
  'host.abandon_unneeded': no,
  'host.auth_failed': no,
  /** The host asks something only a person at the interface can answer. */
  'host.auth_interactive_required': no,
  'host.autonomy_ack_required': no,
  /** Its Koda works alone or still has something of this computer, so it cannot go. */
  'host.autonomy_on': no,
  'host.autonomy_requires_core': no,
  /** `params`: `os`, `step`. */
  'host.boot_service_failed': no,
  /** The host accepted another bundle than the one recorded here. */
  'host.bundle_mismatch': no,
  'host.bundle_too_large': no,
  /** Runs are active, or a request waited 30 s for a channel (L24b §5.1). */
  'host.busy': yes,
  'host.core_down': yes,
  'host.core_incompatible': no,
  'host.core_newer': no,
  /** Internal: 500 writes wait. The run is held `home` (L24b §5.19). */
  'host.deferred_not_found': no,
  'host.disk_full': no,
  'host.forward_limit': no,
  'host.forwarding_denied': no,
  'host.home_denied': no,
  'host.in_use': no,
  /** `params.reason`. */
  'host.install_failed': no,
  /** Internal: a write of an older generation (L24b §5.33.4). */
  'host.install_stale': no,
  /** Internal: the host holds a tombstone for the id. */
  'host.install_tombstoned': no,
  /** Internal: an install is not removed yet (L24b §5.28). */
  'host.installs_remain': no,
  'host.invalid': no,
  'host.jump_cycle': no,
  'host.key_mismatch': no,
  'host.key_mismatch_unconfirmed': no,
  /** The other end failed the challenge of L24b §5.14. Nothing was sent. */
  'host.link_auth_failed': no,
  'host.link_busy': yes,
  'host.local_port_unavailable': yes,
  'host.mirror_invalid': no,
  'host.mode_unavailable': no,
  'host.name_taken': no,
  'host.not_found': no,
  'host.path_denied': no,
  /** The host runs Koda on its own Node, and nobody accepted that yet (L24b §5.29). */
  'host.portable_ack_required': no,
  /** Another machine answers there, or this one lost what Koda put on it (L24b §5.23.1). */
  'host.place_changed': no,
  'host.provider_unreachable': yes,
  'host.proxy_command_unconfirmed': no,
  /** Internal: the desktop cancelled this start (L24b §5.25). */
  'host.run_tombstoned': no,
  'host.secret_missing': no,
  'host.ssh_config_unreadable': no,
  /** `params.option`: what the file asks for and Koda cannot follow. */
  'host.ssh_config_unsupported': no,
  'host.unreachable': yes,
  'host.unsupported_operation': no,
  'host.unsupported_platform': no,
  'host.untrusted_key': no,
  /** `params.policy`. */
  'host.windows_policy': no,
  'remote.call_denied': no,
  'remote.call_expired': no,
  'remote.desktop_confirm_only': no,
  'remote.device_not_found': no,
  'remote.device_revoked': no,
  'remote.disabled': no,
  'remote.invalid_origin': no,
  'remote.pairing_expired': no,
  'remote.pairing_invalid': no,
  'remote.pairing_locked': no,
  'remote.port_in_use': no,
  'remote.push_invalid': no,
  'remote.rate_limited': yes,
  'remote.relay_unreachable': yes,
  /** Told by the relay (L24 §5.8). */
  'remote.room_not_allowed': no,
  'remote.tailscale_unavailable': no,
  'remote.tls_required': no,
  'remote.verification_failed': no,
  /** `params`: `challengeId`, `challenge` (L24 §5.9). */
  'remote.verification_required': no,
  'remote.webauthn_exists': no,
  'remote.webauthn_invalid': no,
  'remote.webauthn_missing': no,
  'remote.webauthn_not_allowed': no,
  /** "Allow on hosts" is for sign-ins only (L03 §5.3). */
  'secret.kind_not_host_allowed': no,
  /** A row of a host that is not valid, or whose run is not of that host (L21 §5.12). */
  'usage.mirror_invalid': no,
  /** The vault of a host (L03 §5.1.1). The first is about its key file. */
  'vault.key_file_insecure': no,
  'vault.host_key_mismatch': yes,
} as const;
