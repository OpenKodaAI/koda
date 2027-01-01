import type { ProcedureClientInterceptorOptions } from '@orpc/server';
import {
  resolveMeta,
  USER_WAIT_TIMEOUT_MS,
  type ResolvedProcedureMeta,
} from '@koda/contracts/procedure-meta';
import { principalKind, type Principal } from '@koda/contracts/principal';
import { procedureMeta, type ProcedurePath } from '@koda/contracts/rpc';
import { KodaError, type Clock, type Logger } from '../kernel';
import { authorizeCall, authorizeInput } from './access';
import { askFirst } from './ask-first';
import type { RpcContext } from './context';
import { assertAccepting, type Lifecycle } from './lifecycle';
import type { RpcGuards, StreamHandle } from './ports';
import { idempotencyKeyOf, isAsyncIterator, releasing, streamIdOf } from './call-helpers';
import {
  inputBytes,
  invalidInput,
  invalidInputCount,
  toKoda,
  toWireError,
  withoutDetail,
} from './wire-errors';

export { toWireError } from './wire-errors';

type Options = ProcedureClientInterceptorOptions<
  RpcContext,
  Record<never, never>,
  Record<never, never>
>;

/** Shape of an oRPC procedure-client interceptor (`@orpc/shared` `Interceptor`). */
export type CallInterceptor = (
  options: Options & { next(options?: Options): Promise<unknown> },
) => Promise<unknown>;

export interface InterceptorDeps {
  clock: Clock;
  logger: Logger;
  guards: RpcGuards;
  /** The draining gate (L01 §4.2); absent = always accepting. */
  lifecycle?: Lifecycle | undefined;
}

async function parseInput(options: Options): Promise<unknown> {
  const schema = options.procedure['~orpc'].inputSchema;
  if (!schema) return options.input;
  const result = await schema['~standard'].validate(options.input);
  if (result.issues) throw invalidInput(result.issues);
  return result.value;
}

/** Runs `run` under the procedure's server-side deadline (L01 §3.2 `timeoutMs`). */
function withDeadline(
  clock: Clock,
  ms: number,
  outer: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<unknown>,
): Promise<unknown> {
  const controller = new AbortController();
  const forward = () => controller.abort(outer?.reason);
  if (outer?.aborted) forward();
  else outer?.addEventListener('abort', forward, { once: true });
  return new Promise((resolve, reject) => {
    const cancel = clock.setTimer(ms, () => {
      controller.abort();
      reject(new KodaError('rpc.timeout', { detail: `${ms} ms` }));
    });
    run(controller.signal)
      .then(resolve, reject)
      .finally(() => {
        cancel();
        outer?.removeEventListener('abort', forward);
      });
  });
}

/**
 * A keyed command whose call failed while its handler may still run (`rpc.timeout`, or the caller
 * aborted): the key stays claimed until the handler itself settles, so a repeat waits for it
 * instead of running the command a second time (L01 §5.10). A handler that then succeeds records
 * its result, which a repeat returns; one that fails releases the key (a row it committed stays
 * pending, and a repeat fails `idempotency.conflict`).
 */
function settleLate(
  deps: InterceptorDeps,
  claim: { key: string; principal: Principal; path: ProcedurePath; input: unknown },
  settled: Promise<unknown>,
): void {
  settled.then(
    (result) => {
      try {
        deps.guards.idempotency.record({ ...claim, result });
      } catch (error) {
        deps.logger.error('idempotency result not recorded', { procedure: claim.path, error });
      }
    },
    () => deps.guards.idempotency.release(claim),
  );
}

/**
 * Wraps every procedure call before oRPC's own input validation, enforcing the metadata of L01
 * §3.2, §4.2, §5.7, §5.9 and §5.10, in this order: principal, base `access` and static `scope`;
 * the per-client rate limit; `maxInputBytes`; the draining gate; `scopeFor` and `accessFor` on
 * parsed input for remote principals; the idempotency store for commands with a key (never for a
 * `sensitive` procedure); for a device the lock of L24 §5.9 and the question of L24 §3.4, which no
 * `timeoutMs` cuts short; the stream registry for streams; `timeoutMs`. Maps every failure to a
 * `KodaError` on the wire and logs one line per call, never with input or output, and for a
 * `sensitive` procedure without any error text.
 *
 * At critical disk (`guards.disk`, L02 §5.12) a command that does not declare
 * `allowedAtCriticalDisk` fails `db.readonly` before it runs.
 */
export function createCallInterceptor(deps: InterceptorDeps): CallInterceptor {
  return async ({ next, ...options }) => {
    const procedure = options.path.join('.');
    const { principal, clientId } = options.context;
    const started = deps.clock.monotonic();
    /** The time of a person, or of a dialog, says nothing about the Core. */
    let waited = false;
    let meta: ResolvedProcedureMeta | undefined;
    let code = 'ok';
    let issues: string | undefined;
    let claimed: { key: string; input: unknown } | undefined;
    let settled: Promise<unknown> | undefined;
    try {
      const declared = procedureMeta(procedure);
      if (!declared) throw new KodaError('rpc.not_found', { detail: procedure });
      meta = resolveMeta(declared);
      const path = procedure as ProcedurePath;
      const needsInput = authorizeCall(procedure, meta, principal, deps.guards);
      const retryAfterMs = deps.guards.rateLimit.take(principal, clientId);
      if (retryAfterMs !== null) {
        throw new KodaError('rpc.rate_limited', { params: { retryAfterMs } });
      }
      const { devices } = deps.guards;
      if (meta.kind === 'command') devices?.checkOpen(principal, path);
      if (
        meta.kind === 'command' &&
        !meta.allowedAtCriticalDisk &&
        deps.guards.disk.state() === 'critical'
      ) {
        throw new KodaError('db.readonly', { detail: 'critical disk' });
      }
      if (inputBytes(options.input) > meta.maxInputBytes) {
        throw new KodaError('rpc.payload_too_large', {
          params: { maxBytes: meta.maxInputBytes },
        });
      }
      if (deps.lifecycle) assertAccepting(deps.lifecycle, meta);
      // The archive capability exists only on the private storage port (L10 §5.9).
      if (
        path === 'agents.importStage' &&
        typeof options.input === 'object' &&
        options.input !== null &&
        'fromArchive' in options.input
      ) {
        throw new KodaError('import.invalid');
      }
      const rawKey =
        meta.kind === 'command' && !meta.sensitive && !meta.ownsIdempotencyKey
          ? idempotencyKeyOf(options.input)
          : undefined;
      let input: unknown = options.input;
      if (needsInput || rawKey !== undefined || meta.kind === 'stream') {
        input = await parseInput(options);
      }
      const asks = needsInput && (await authorizeInput(path, meta, principal, input, deps.guards));
      if (rawKey !== undefined) {
        const stored = await deps.guards.idempotency.lookup({
          key: rawKey,
          principal,
          path,
          input,
        });
        if (stored) return stored.result;
        claimed = { key: rawKey, input };
      }
      if (meta.kind === 'command') devices?.accepted(principal, path);
      waited = asks || meta.nativeConfirm === true || meta.timeoutMs === USER_WAIT_TIMEOUT_MS;
      if (asks && devices && !devices.askedByOwner(path)) {
        await askFirst(devices, deps, {
          ...{ path, meta, principal, input },
          signal: options.signal,
          readAgain: () => parseInput(options),
        });
      }
      let context = options.context;
      let handle: StreamHandle | undefined;
      if (meta.kind === 'stream') {
        const streamId = streamIdOf(input);
        handle = deps.guards.streams.open({
          principal,
          clientId,
          path,
          ...(streamId === undefined ? {} : { streamId }),
        });
        const opened = handle;
        if (options.signal?.aborted) opened.abort();
        else options.signal?.addEventListener('abort', () => opened.abort(), { once: true });
        context = { ...context, stream: opened };
      }
      const timeoutMs = meta.timeoutMs;
      const claim = claimed;
      // The handler's own promise: it may outlive the deadline (L01 §5.10, see `settleLate`).
      const invoke = (signal: AbortSignal | undefined): Promise<unknown> => {
        const call = () => next({ ...options, context, ...(signal ? { signal } : {}) });
        settled = claim
          ? deps.guards.idempotency.within({ key: claim.key, principal }, call)
          : call();
        return settled;
      };
      let result: unknown;
      try {
        result = await (timeoutMs === null
          ? invoke(handle?.signal)
          : withDeadline(deps.clock, timeoutMs, options.signal, invoke));
      } catch (error) {
        handle?.release();
        throw error;
      }
      if (claim) {
        claimed = undefined;
        deps.guards.idempotency.record({
          key: claim.key,
          principal,
          path,
          input: claim.input,
          result,
        });
      }
      if (handle) {
        if (!isAsyncIterator(result)) {
          handle.release();
          return result;
        }
        const sensitive = meta.sensitive === true;
        return releasing(result, handle, (error) => {
          const koda = toKoda(error);
          if (koda.code === 'db.corrupt') deps.guards.damaged?.();
          if (koda.code === 'core.internal')
            deps.logger.error('rpc stream failed', { procedure, ...(sensitive ? {} : { error }) });
          return toWireError(sensitive ? withoutDetail(koda) : koda);
        });
      }
      return result;
    } catch (error) {
      if (claimed) {
        const claim = { ...claimed, principal, path: procedure as ProcedurePath };
        if (settled) settleLate(deps, claim, settled);
        else deps.guards.idempotency.release(claim);
      }
      let koda = toKoda(error);
      if (meta?.sensitive && koda.code === 'rpc.invalid_input') {
        koda = invalidInputCount(koda);
      } else if (meta?.sensitive) {
        koda = withoutDetail(koda);
        if (koda.code === 'core.internal') deps.logger.error('rpc call failed', { procedure });
      } else if (koda.code === 'core.internal') {
        deps.logger.error('rpc call failed', { procedure, error });
      }
      code = koda.code;
      if (code === 'db.corrupt') deps.guards.damaged?.();
      // Issue paths only: `invalidInput` never puts a value in `detail` (L01 §10.12).
      if (koda.code === 'rpc.invalid_input') issues = koda.detail;
      throw toWireError(koda);
    } finally {
      const ms = deps.clock.monotonic() - started;
      if (meta && meta.kind !== 'stream' && !waited) deps.guards.timed?.(procedure, ms);
      const fields = {
        procedure,
        principal: principalKind(principal),
        ms,
        code,
        ...(issues === undefined ? {} : { issues }),
      };
      if (ms > 100) deps.logger.info('rpc call', fields);
      else deps.logger.debug('rpc call', fields);
    }
  };
}
