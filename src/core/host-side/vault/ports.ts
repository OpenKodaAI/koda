import type { Db, KernelMeta, WriteTx } from '../../db';
import type { Clock, Logger } from '../../kernel';
import type { RandomBytes, SecretRedactor } from '../../secrets';
import type { HostlinkServices } from '../link';

/** The vault of a host that runs automations on its own (L03 §5.1.1, L24b §5.33.3). */

type Services = Required<NonNullable<HostlinkServices['vault']>>;
export type VaultPut = Parameters<Services['put']>[0];
export interface VaultEntry {
  ref: string;
  kind: VaultPut['kind'];
  scope: string[];
  expiresAt: number | null;
  updatedAt: number;
}

/** What `hostlink.hello` says about it. */
export type VaultState =
  'none' | 'ok' | 'key_file_insecure' | 'host_key_mismatch' | 'orphan_deleted';

/** Whether a key file is ours alone. The two systems answer it differently. */
export interface KeyFileGuard {
  /** Makes a new, still empty file ours alone. */
  protect(path: string): void;
  /** `fd` is the open file. False when anybody else could have read or changed it. */
  own(fd: number, path: string): boolean;
  /** The check is fast enough for every use of the key. */
  cheap: boolean;
}

/** The places where a test stops the Core (L03 §5.1.1 "Rotation"). */
export type VaultStep = 'rotate.written' | 'rotate.encrypted' | 'rotate.renamed';

/** A run of an installed automation asks for what its template names. */
export interface VaultUse {
  /** Undefined for what the listener and the poller of the automation read. */
  runId?: string | undefined;
  automationId: string;
  refs: readonly string[];
}

export interface VaultDeps {
  db: Db;
  meta: KernelMeta;
  clock: Clock;
  logger: Logger;
  redactor: Pick<SecretRedactor, 'prime' | 'release'>;
  namespace: string;
  /** `~/.koda/n/<ns>`. */
  folder: string;
  guard: KeyFileGuard;
  random: RandomBytes;
  /** The audit row of the entries that a run opened, in its transaction. References only. */
  used(tx: WriteTx, use: VaultUse): void;
  fault?: (step: VaultStep) => void;
}

/** One OAuth grant that this host refreshes by itself. */
export interface VaultGrant {
  ref: string;
  grantId: string;
  tokenUrl: string;
  client: { id: string; secret?: string | undefined };
  refreshToken: string;
}

export interface VaultAccess {
  accessToken: string;
  expiresAt: number | null;
}

export interface HostVault {
  state(): VaultState;
  /** `hello` carried the state. The next call about the vault says that the desktop wrote it down. */
  told(): void;
  /** Only a person's own wish renews a key that failed its check (R5000). */
  enable(options: { rotate: boolean }): 'created' | 'present' | 'rotated';
  /** Rows and key files are gone. `orphan` keeps the reason for the next `hello`. */
  wipe(reason?: 'orphan_deleted'): void;
  put(input: VaultPut): void;
  delete(refs: readonly string[]): void;
  list(): VaultEntry[];
  /**
   * The values that this automation may use, with one audit row. What is not there is left out. A
   * grant gives its access token and the end of it, never the refresh token; `stale` needs a new
   * one first.
   */
  use(use: VaultUse): {
    values: { ref: string; value: string; expiresAt?: number }[];
    stale: string[];
  };
  grant(ref: string): VaultGrant | undefined;
  /** The vendor answered. A new refresh token is on the disk before anybody has the access token. */
  refreshed(ref: string, next: VaultAccess & { refreshToken?: string | undefined }): void;
  /** Keys that this host made for itself. No desktop can name them. */
  own: {
    get(name: string): string | undefined;
    set(name: string, value: string): void;
    delete(name: string): void;
  };
  /** Runs after entries arrived. */
  onPut(listener: () => void): () => void;
}
