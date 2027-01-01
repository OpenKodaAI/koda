import type { hostlinkContract } from '@koda/contracts/link';
import type { Principal } from '@koda/contracts/principal';
import type { v1 } from '@koda/contracts/rpc/system';
import type { LinkServices } from '../../link';

/** What the Core of a host serves to its desktop, one part from each area of it (L24b §3.2). */
export type HostlinkServices = LinkServices<typeof hostlinkContract>;
export type SystemV1Services = LinkServices<typeof v1>;

/** L09 §5.16, as the desktop uses it. Nobody else decides about it on a host. */
export interface HostKillSwitch {
  engaged(): boolean;
  /** Which time somebody engaged it on the host itself, while that is not released (R5616). */
  here(): number | undefined;
  /**
   * Without a vault: the link has proved who asks, and a host signs no rows of policy. A release
   * lifts what was engaged here up to `seen`, and nothing later.
   */
  set(engaged: boolean, by: Principal, seen?: number): Promise<void>;
}

/** The runs of this host, as the link and its limits need them. */
export interface HostRunStates {
  /** Every run that has not ended and is not paused. */
  active(): string[];
  /** `running` alone. A host that waits for a person may stop (L24b §5.13). */
  running(): number;
}

/** What `hostlink.hello` says about the vault. Package C4 has it. */
export type HostVaultState =
  'none' | 'ok' | 'key_file_insecure' | 'host_key_mismatch' | 'orphan_deleted';
