import { Buffer } from 'node:buffer';
import { ORPCError, ValidationError } from '@orpc/contract';
import { KodaError, asKodaError } from '../kernel';

/** How errors cross the wire (L01 §3.7, §5.10): status codes, input issues, sensitive stripping. */

const STATUS: Partial<Record<string, number>> = {
  'rpc.invalid_input': 400,
  'rpc.forbidden': 403,
  'rpc.not_found': 404,
  'rpc.timeout': 504,
  'rpc.payload_too_large': 413,
  'rpc.rate_limited': 429,
  'core.unavailable': 503,
  'core.shutting_down': 503,
};

/** Turns a `KodaError` into the oRPC error that carries it to the client in `data`. */
export function toWireError(error: KodaError): ORPCError<string, ReturnType<KodaError['toJSON']>> {
  return new ORPCError(error.code, {
    status: STATUS[error.code] ?? 500,
    message: error.code,
    data: error.toJSON(),
  });
}

/** Caps on what a client-chosen key name may put in `detail` and the log (L01 §5.10). */
export const ISSUE_LIMITS = { segmentChars: 64, paths: 20 } as const;

/** Issue counts of the `rpc.invalid_input` errors `invalidInput` built. */
const issueCounts = new WeakMap<KodaError, number>();

function segment(part: unknown): string {
  const text =
    typeof part === 'object' && part !== null && 'key' in part ? String(part.key) : String(part);
  return text.length > ISSUE_LIMITS.segmentChars
    ? `${text.slice(0, ISSUE_LIMITS.segmentChars)}…`
    : text;
}

/**
 * Zod issue paths, without values (L01 §5.10, §10.12). An unknown key is reported by its name
 * under its parent's path (`unrecognized_keys` issues carry the names in `keys`). Key names are
 * client data: each segment is cut at 64 characters and at most 20 paths are listed.
 */
export function invalidInput(
  issues: readonly { path?: readonly unknown[] | undefined; keys?: unknown }[],
): KodaError {
  const paths = issues.flatMap((issue) => {
    const base = (issue.path ?? []).map(segment);
    const keys = Array.isArray(issue.keys) ? issue.keys.map(segment) : [];
    if (keys.length === 0) return [base.join('.') || '(root)'];
    return keys.map((key) => [...base, key].join('.'));
  });
  const shown = paths.slice(0, ISSUE_LIMITS.paths);
  const more = paths.length - shown.length;
  const error = new KodaError('rpc.invalid_input', {
    detail: `invalid: ${shown.join(', ')}${more > 0 ? ` (+${more} more)` : ''}`,
  });
  issueCounts.set(error, paths.length);
  return error;
}

/**
 * `rpc.invalid_input` of a `sensitive` procedure (L01 §3.2): only the number of issues, since even
 * a key name the client sent may be a secret pasted in the wrong place.
 */
export function invalidInputCount(error: KodaError): KodaError {
  const count = issueCounts.get(error);
  return new KodaError('rpc.invalid_input', {
    detail: count === undefined ? 'invalid' : `invalid: ${count} issue(s)`,
  });
}

/** oRPC input-validation failures become `rpc.invalid_input`. */
function fromOrpcError(error: ORPCError<string, unknown>): KodaError {
  if (error.cause instanceof ValidationError) return invalidInput(error.cause.issues);
  return new KodaError('core.internal', { detail: `${error.code}: ${error.message}` });
}

export function toKoda(error: unknown): KodaError {
  if (error instanceof KodaError) return error;
  if (error instanceof ORPCError) return fromOrpcError(error);
  return asKodaError(error);
}

/** The error without its developer text, for `sensitive` procedures (L01 §3.2). */
export function withoutDetail(error: KodaError): KodaError {
  const params = error.messageRef.params;
  return new KodaError(error.code, {
    retryable: error.retryable,
    ...(params ? { params } : {}),
    ...(error.cause ? { cause: error.cause } : {}),
  });
}

/** Size of the input as sent; non-JSON input is left to the schema to refuse. */
export function inputBytes(input: unknown): number {
  if (input === undefined) return 0;
  try {
    return Buffer.byteLength(JSON.stringify(input));
  } catch {
    return 0;
  }
}
