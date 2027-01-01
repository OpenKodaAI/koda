import type { HostAuthKind, HostTransport } from '@koda/contracts/views/hosts';
import type { KodaErrorCode } from '../kernel';

/** The part of a `hosts` row that decides how Koda reaches the host (L24b §2.1). */
export interface HostRecord {
  id: string;
  name: string;
  /** A jump host that Koda made from the user's file. */
  hidden: boolean;
  address: string | null;
  port: number;
  username: string | null;
  auth: HostAuthKind;
  keyPath: string | null;
  passphraseSecret: string | null;
  passwordSecret: string | null;
  jumpHostId: string | null;
  transport: HostTransport;
  alias: string | null;
  proxyCommandSha256: string | null;
  /** `confirmedAt` is null after an import: the key is known, and nobody here has trusted it. */
  hostKey: { alg: string; sha256: string; confirmedAt: number | null } | null;
  linkBlock: LinkBlock | null;
  lastError: KodaErrorCode | null;
  keepConnected: boolean;
  namespace: string;
  platform: 'posix' | 'windows' | null;
  archivedAt: number | null;
  cleanupPending: boolean;
}

/** What survives a restart, so that a restart is no new attempt (`hosts.link_block`). */
export type LinkBlock = 'auth_failed' | 'key_mismatch' | 'needs_user';
