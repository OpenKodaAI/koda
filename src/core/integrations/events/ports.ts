import type { Clock } from '../../kernel';
import type { ConnectionTransport } from '../../provider-net';

/** What the account sources of L18 §5.7.1 need from the integrations and the vault. */
export interface AccountEventDeps {
  transport: ConnectionTransport;
  clock: Clock;
  credentials: {
    /** Whether the account has the separate API credential of L16 §5.13. */
    hasApi(accountId: string): boolean;
    /** That credential, for this origin only. Throws when it is missing. */
    api(integrationId: string, accountId: string, origin: string): string;
    /** Where that credential may go, for a vendor with one address per customer. */
    apiOrigins(accountId: string): readonly string[];
    /** Values inside of a credential that no text may show. */
    hide(accountId: string, values: readonly string[]): void;
    /** The token of the account itself, for a vendor whose Web API takes it. */
    account(accountId: string, signal: AbortSignal): Promise<string>;
  };
  actors: {
    get(accountId: string): string | null;
    /** The vendor user that the credential belongs to. */
    set(accountId: string, actorId: string): void;
  };
  /** The vendor refused the token of the account. L16 checks it and marks the account. */
  rejected(accountId: string): void;
}
