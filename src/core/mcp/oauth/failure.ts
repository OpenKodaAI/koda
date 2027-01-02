import { KodaError, isKodaError, type KodaErrorCode } from '../../kernel';

/** What a vendor can answer, in one word each. Nothing else of its answer reaches a person or a log. */
const REASONS: Record<string, string> = Object.fromEntries([
  ...[
    'invalid_request',
    'invalid_client',
    'invalid_grant',
    'unauthorized_client',
    'unsupported_grant_type',
    'unsupported_response_type',
    'invalid_scope',
    'invalid_target',
    'server_error',
    'temporarily_unavailable',
    'invalid_redirect_uri',
    'invalid_client_metadata',
    'device_flow_disabled',
    'consent_required',
    'timeout',
    'unreachable',
    'unreadable',
  ].map((reason) => [reason, reason]),
  // The names that GitHub and Slack have for the same things.
  ['incorrect_client_credentials', 'invalid_client'],
  ['bad_client_secret', 'invalid_client'],
  ['invalid_client_id', 'invalid_client'],
  ['redirect_uri_mismatch', 'invalid_redirect_uri'],
  ['bad_redirect_uri', 'invalid_redirect_uri'],
  ['bad_verification_code', 'invalid_grant'],
  ['incorrect_device_code', 'invalid_grant'],
  ['invalid_code', 'invalid_grant'],
  ['code_already_used', 'invalid_grant'],
  ['missing_scope', 'invalid_scope'],
]);
export type FailedStep =
  'mcp.oauth_registration_failed' | 'mcp.oauth_refused' | 'mcp.oauth_exchange_failed';
const steps: readonly KodaErrorCode[] = [
  'mcp.oauth_registration_failed',
  'mcp.oauth_refused',
  'mcp.oauth_exchange_failed',
] satisfies FailedStep[];

/** Names the step that failed, with the vendor's reason when it is one that Koda knows. */
export function refused(step: FailedStep, vendor?: unknown) {
  const reason =
    typeof vendor === 'string' && Object.hasOwn(REASONS, vendor) ? REASONS[vendor] : undefined;
  return new KodaError(step, reason ? { params: { reason } } : {});
}
/** The transport's own failures, told as the step that they ended. */
export function duringStep(step: FailedStep, error: unknown) {
  if (!isKodaError(error)) return refused(step, 'unreadable');
  if (error.code === 'net.timeout') return refused(step, 'timeout');
  if (error.code === 'net.unreachable') return refused(step, 'unreachable');
  if (error.code === 'mcp.oauth_metadata_invalid' || error.code === 'net.too_large')
    return refused(step, 'unreadable');
  return error;
}
/** Nothing was decided about the grant: the vendor or the network was away for a moment. */
export function temporary(error: unknown) {
  return (
    isKodaError(error) &&
    (['net.timeout', 'net.unreachable'].includes(error.code) ||
      ['server_error', 'temporarily_unavailable'].some(
        (reason) => reason === error.messageRef.params?.reason,
      ))
  );
}
/** What may leave a flow: the code, and the reason of a step that Koda chose itself. */
export function carried(error: unknown, fallback: KodaErrorCode) {
  if (!isKodaError(error)) return new KodaError(fallback);
  const step = steps.find((code) => code === error.code) as FailedStep | undefined;
  return step ? refused(step, error.messageRef.params?.reason) : new KodaError(error.code);
}
