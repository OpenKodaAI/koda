import type { KodaErrorCode } from '@koda/contracts/errors';
import { asKodaError, isKodaError, isOffline } from '../../kernel';

/** What a failed request means for the value it carried (L17 §4.6). */

export const BACKOFF_MIN = 60_000;
const BACKOFF_MAX = 3_600_000;
export const ATTEMPTS = 10;

export type Failure =
  /** The same request can work later. */
  | { kind: 'transient'; code: KodaErrorCode; network: boolean; waitMs?: number }
  /** The tracker answered no. */
  | { kind: 'permanent'; code: KodaErrorCode }
  /** The credential does not work, so nothing of the account does. */
  | { kind: 'account'; code: KodaErrorCode };

const PERMANENT = new Set([
  'integrations.scope_missing',
  'tasks.external_not_found',
  'rpc.invalid_input',
]);
const ACCOUNT = new Set([
  'integrations.account_expired',
  'integrations.api_credential_required',
  'integrations.api_credential_invalid',
  'integrations.not_connected',
  'integrations.account_not_found',
  'vault.locked',
  'secret.not_found',
]);

export function failureOf(error: unknown): Failure {
  const { code } = asKodaError(error);
  if (PERMANENT.has(code)) return { kind: 'permanent', code };
  if (ACCOUNT.has(code)) return { kind: 'account', code };
  const wait = isKodaError(error) ? error.messageRef.params?.['retryAfterMs'] : undefined;
  return {
    kind: 'transient',
    code,
    network: isKodaError(error) && isOffline(error),
    ...(typeof wait === 'number' && Number.isFinite(wait)
      ? { waitMs: Math.min(wait, BACKOFF_MAX) }
      : {}),
  };
}

/** Doubles with each attempt up to an hour. A longer wait that the tracker asked for wins (R5756). */
export const waitAfter = (attempts: number, asked = 0): number =>
  Math.max(asked, Math.min(BACKOFF_MAX, BACKOFF_MIN * 2 ** Math.max(0, attempts - 1)));
