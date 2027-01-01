import type { CredentialKindSchema } from '@koda/contracts/link/shared';
import type * as z from 'zod';
import type { Db, WriteTx } from '../../db';
import type { Clock, Logger } from '../../kernel';
import type { CoreLinks, HostHello } from '../link/ports';

/** The credentials that a host keeps for its installed automations, seen from the desktop (§5.33.3). */

export type VaultKind = Exclude<z.infer<typeof CredentialKindSchema>, 'vault-fill'>;
export type VaultReport = HostHello['vault'];

/** What an installed template names. The scope says which automations may use it. */
export interface VaultWant {
  ref: string;
  kind: VaultKind;
  scope: readonly string[];
  expiresAt?: number | undefined;
}

export interface VaultRow {
  ref: string;
  kind: VaultKind;
  scope: string[];
  pushedAt: number | null;
  expiresAt: number | null;
  state: 'present' | 'put_owed' | 'delete_owed';
  grantId: string | null;
}

export interface DesktopVaultDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  cores: Pick<CoreLinks, 'current'>;
  /** The person turned "Run on its own" on. Before that nothing leaves this computer. */
  isOn(hostId: string): boolean;
  /** Undefined while the vault here is locked, or when the value is gone. */
  valueOf(entry: { ref: string; kind: VaultKind }): string | undefined;
  /** L16 sends copies of tokens and the grants made for a host, and decides what may travel. */
  integrations(): { reconnect(hostId: string, signal: AbortSignal): Promise<void> };
}

export type { CoreLinks, Db, WriteTx };
