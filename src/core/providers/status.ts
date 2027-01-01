import type { KodaErrorCode } from '@koda/contracts/errors';
import { ERROR_CATALOGUE } from '@koda/contracts/errors';
import type { ConnectionStatus, CredentialStatus } from '@koda/contracts/entities/provider';
import type { BootState, ProvidersContext } from './context';
import type { SecretInfo } from './ports';
import type { ConnectionRow, CredentialRow, PrvId } from './store';

/** How a test or call failure moves a credential (L04 §4.1). */
export type TestOutcome = 'ok' | 'auth' | 'transient' | 'other';

/** Classifies a failure code: auth, transient (retryable: timeout, 5xx, rate limit) or other. */
export function outcomeOf(code: string): Exclude<TestOutcome, 'ok'> {
  if (code === 'provider.auth_failed') return 'auth';
  const entry = (ERROR_CATALOGUE as Record<string, { retryable: boolean } | undefined>)[code];
  return entry?.retryable ? 'transient' : 'other';
}

/**
 * L04 §4.1 transitions for a test (`providers.test` by the user, or `system` after a key save).
 * ¹ A transient failure on an `ok` or `untested` credential does not flip it (§4.2: it leaves an
 * `untested` one `untested`); `signed-out` leaves only on `ok`.
 */
export function afterTest(status: CredentialStatus, outcome: TestOutcome): CredentialStatus {
  if (outcome === 'ok') return 'ok';
  if (status === 'signed-out') return 'signed-out';
  if ((status === 'ok' || status === 'untested') && outcome === 'transient') return status;
  return 'error';
}

export interface DerivedCredential {
  status: CredentialStatus;
  /** A catalogued code; for a derived error, `vault.locked` or `secret.not_found` (§9.1 item 4). */
  lastError: KodaErrorCode | string | null;
}

/**
 * The credential's status as shown: a key whose vault is locked or whose secret is gone is
 * `error` with that code, derived without writing the row (breakdown §6 Q17, R99).
 */
export function deriveCredential(row: CredentialRow, secrets: SecretInfo): DerivedCredential {
  if (row.kind === 'api-key') {
    if (row.secret_id === null) return { status: 'error', lastError: 'secret.not_found' };
    const health = secrets.health(row.secret_id);
    if (health === 'locked') return { status: 'error', lastError: 'vault.locked' };
    if (health === 'missing') return { status: 'error', lastError: 'secret.not_found' };
  }
  return { status: row.status, lastError: row.last_error };
}

/**
 * L04 §4.2: `connected` when the default credential is `ok` (or `untested` with a successful test
 * in this boot); `error` when it is `error`/`signed-out` or when credentials exist without a
 * default; `disconnected` with no credential. A local default follows the last discovery round.
 */
export function connectionStatus(
  connection: ConnectionRow,
  credentials: readonly CredentialRow[],
  secrets: SecretInfo,
  boot: BootState,
): ConnectionStatus {
  if (credentials.length === 0) return 'disconnected';
  const def = credentials.find((c) => c.id === connection.default_credential_id);
  if (!def) return 'error';
  if (def.kind === 'local') {
    return boot.localAnswered.get(connection.id) === true ? 'connected' : 'error';
  }
  const { status } = deriveCredential(def, secrets);
  if (status === 'ok') return 'connected';
  if (status === 'untested') return boot.okThisBoot.has(def.id) ? 'connected' : 'disconnected';
  return 'error';
}

/** The status of one stored connection now. */
export function statusOf(ctx: ProvidersContext, connectionId: string): ConnectionStatus {
  const row = ctx.store.connection(connectionId);
  if (!row) return 'disconnected';
  return connectionStatus(row, ctx.store.credentials(row.id), ctx.secretInfo, ctx.boot);
}

/**
 * Records the status of `connectionId` now; `settle()` compares it with the status after the
 * change and emits `provider.connected` / `provider.disconnected` on the bus (L04 §3).
 */
export function watchStatus(ctx: ProvidersContext, connectionId: PrvId) {
  const before = statusOf(ctx, connectionId);
  return {
    before,
    settle(): void {
      const after = statusOf(ctx, connectionId);
      if (after === before) return;
      try {
        if (after === 'connected') ctx.bus.emit('provider.connected', { providerId: connectionId });
        else if (before === 'connected') {
          ctx.bus.emit('provider.disconnected', { providerId: connectionId });
        }
      } catch (error) {
        ctx.logger.error('provider status event not emitted', { error });
      }
    },
  };
}
