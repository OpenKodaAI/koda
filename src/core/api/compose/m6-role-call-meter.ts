import * as z from 'zod';
import { ConnectionIdSchema, CredentialIdSchema } from '@koda/contracts/entities/provider';
import {
  UsageCountsSchema,
  type UsageCounts,
  type UsageEventInput,
} from '@koda/contracts/entities/usage';
import { KodaError, isKodaError } from '../../kernel';
import type { ModelInfo, ConnectionInfo } from '../../providers';
import type { ExternalRuntime, OneShotRequest } from '../../runtimes';
import type { UsageLedger } from '../../usage';
import type { Target } from './m6-role-call-launch';
import type { Kernel } from './types';

const resultSchema = z.strictObject({
  text: z.string().max(200_000).trim().min(1),
  usage: UsageCountsSchema.nullable(),
});
type Result = Awaited<ReturnType<ExternalRuntime['oneShot']>>;
const denied = new Set([
  'runtime.blocked_by_policy',
  'runtime.one_shot_unsupported',
  'runtime.start_timeout',
  'runtime.killed',
  'guardrail.denied',
  'guardrail.killed',
  'rpc.cancelled',
  'core.internal',
]);

/** Never propagate a child's diagnostic, parameters or arbitrary rejection value. */
export function safeFailure(error: unknown, signal: AbortSignal) {
  if (signal.aborted) {
    const reason = signal.reason;
    if (reason === 'timeout') return new KodaError('runtime.start_timeout');
    if (reason === 'kill') return new KodaError('guardrail.killed');
    return new KodaError('rpc.cancelled');
  }
  return new KodaError(
    isKodaError(error) && denied.has(error.code) ? error.code : 'runtime.protocol_error',
  );
}

export async function bounded<T>(
  signal: AbortSignal,
  operation: Promise<T>,
  discard?: (late: T) => Promise<void>,
): Promise<T> {
  let abort!: () => void;
  const stop = new Promise<never>((_, reject) => {
    abort = () => reject(safeFailure(null, signal));
  });
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try {
    const result = await Promise.race([operation, stop]);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (discard && signal.aborted) void operation.then(discard).catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

interface Meter {
  input: OneShotRequest;
  model: ModelInfo;
  connection: ConnectionInfo;
  target: Target;
  usage: Pick<UsageLedger, 'record'>;
  check(text: string): void;
}

/** Only CLI jobs cross this boundary. Provider-net already records native calls. */
export async function metered(
  k: Pick<Kernel, 'ids' | 'clock' | 'logger'>,
  meter: Meter,
  invoke: () => Promise<Result>,
) {
  const { input, model, connection, target } = meter;
  const startedAt = k.clock.now();
  const base = {
    startedAt,
    idempotencyKey: [input.purpose, k.ids.ulid(), 0, 1, model.slug, 0].join(':'),
    purpose: input.purpose,
    runtime: target.runtime,
    source: 'subscription' as const,
    providerId: ConnectionIdSchema.parse(connection.id),
    credentialId: CredentialIdSchema.parse(target.credentialId),
    providerBrand: connection.brand,
    providerLabel: connection.name.slice(0, 80),
    modelId: model.id,
    modelSlug: model.slug,
    modelLabel: model.profile.name.slice(0, 200),
    attribution: input.attribution,
    calls: null,
  };
  let usage: UsageCounts | null = null;
  let error: KodaError | undefined;
  try {
    const raw = await bounded(input.signal, invoke());
    const counts = UsageCountsSchema.safeParse(raw?.usage);
    if (counts.success && Object.values(counts.data).some((v) => v !== undefined))
      usage = counts.data;
    const result = resultSchema.parse(raw);
    meter.check(result.text);
    return { text: result.text, usage };
  } catch (cause) {
    error = safeFailure(cause, input.signal);
    throw error;
  } finally {
    const at = k.clock.now();
    const event: UsageEventInput = {
      ...base,
      at,
      latencyMs: Math.max(0, at - startedAt),
      usage,
      status: error ? (input.signal.aborted ? 'aborted' : 'error') : 'ok',
      ...(error ? { errorCode: error.code } : {}),
    };
    try {
      meter.usage.record(event);
    } catch {
      // A post-commit exception can mean the first write already succeeded.
      k.logger.error('role usage write failed, retrying once');
      meter.usage.record(event);
    }
  }
}
