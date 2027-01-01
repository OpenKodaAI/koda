import { implement, isProcedure, type AnyRouter } from '@orpc/server';
import {
  applicationContract,
  contractWithTestHooks,
  procedureMeta,
  type ProcedurePath,
} from '@koda/contracts/rpc';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { KodaError } from '../../kernel';
import type { RpcContext } from '../context';

/**
 * What every routes file shares: the contract implementer `os` and the stub handler. Each
 * `routes/<module>.ts` returns its namespaces' handlers; `router.ts` only assembles them.
 */
export function createImplementer() {
  return implement(applicationContract).$context<RpcContext>();
}

export function createTestImplementer() {
  return implement(contractWithTestHooks()).$context<RpcContext>();
}

export type Implementer = ReturnType<typeof createImplementer>;

/** A value or a promise of it: facades may answer synchronously (SQLite) or not. */
export type MaybePromise<T> = T | Promise<T>;

const STUBS = new WeakSet<object>();

/**
 * The handler of a procedure whose module has not landed yet: fails with the catalogued
 * `rpc.not_found`. A stub is not advertised in `capabilities` (`servedProcedures`). Replace
 * `notImplemented('<path>')` with the real handler in the module's routes file.
 */
export function notImplemented(path: ProcedurePath): () => never {
  const handler = (): never => {
    throw new KodaError('rpc.not_found', { detail: `${path} is not implemented yet` });
  };
  STUBS.add(handler);
  return handler;
}

interface Invocation<I> {
  input: I;
  context: RpcContext;
  signal?: AbortSignal | undefined;
}
/** A handler that calls one method of a module's service, or the stub while there is none. */
export function call<I, O>(
  path: ProcedurePath,
  method: ((input: I, caller: ConnectionCaller) => MaybePromise<O>) | undefined,
) {
  if (!method) return notImplemented(path);
  return ({ input, context, signal }: Invocation<I>) =>
    method(input, { ...context, signal: context.stream?.signal ?? signal });
}

/**
 * Paths of `router` whose handler is real (not `notImplemented`), in router order. Walks the
 * implemented procedures themselves: oRPC's `traverseContractProcedures` would visit the contract
 * hidden on an `implement()` router instead.
 */
export function servedProcedures(router: AnyRouter): ProcedurePath[] {
  const served: ProcedurePath[] = [];
  const walk = (node: unknown, path: readonly string[]): void => {
    if (isProcedure(node)) {
      const name = path.join('.');
      if (!STUBS.has(node['~orpc'].handler) && procedureMeta(name)) {
        served.push(name as ProcedurePath);
      }
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    for (const [key, child] of Object.entries(node)) walk(child, [...path, key]);
  };
  walk(router, []);
  return served;
}

/** `capabilities` of `system.hello` (L01 §3.3): `<path>@<since>` of every served procedure. */
export function capabilitiesOf(served: readonly ProcedurePath[]): string[] {
  return served.flatMap((path) => {
    const entry = procedureMeta(path);
    return entry ? [`${path}@${entry.since}`] : [];
  });
}
