import type {
  AnyContractRouter,
  AnySchema,
  ContractProcedure,
  InferSchemaInput,
  InferSchemaOutput,
} from '@orpc/contract';
import { isContractProcedure } from '@orpc/contract';
import { implement, type AnyRouter } from '@orpc/server';
import { KodaError, type KodaErrorCode } from '../kernel';

/** What a handler of the link knows besides its input. */
export interface LinkCaller {
  signal: AbortSignal | undefined;
}
type Answer<I, O> = (input: I, caller: LinkCaller) => O | Promise<O>;

/** The methods of a contract as plain functions. Each package gives the ones that it owns. */
export type LinkServices<T extends AnyContractRouter> =
  T extends ContractProcedure<
    infer I extends AnySchema,
    infer O extends AnySchema,
    infer _Errors,
    infer _Meta
  >
    ? Answer<InferSchemaOutput<I>, InferSchemaInput<O>>
    : { [K in keyof T]?: T[K] extends AnyContractRouter ? LinkServices<T[K]> : never };

const NEVER = new AbortController().signal;

/** A router with every path of the contract. One that nobody serves answers with `missing`. */
export function linkRouter<T extends AnyContractRouter>(
  contract: T,
  services: LinkServices<T>,
  missing: KodaErrorCode,
): AnyRouter {
  const walk = (node: unknown, given: unknown, path: string): unknown => {
    if (isContractProcedure(node)) {
      const method = given as Answer<unknown, unknown> | undefined;
      return implement(node).handler(({ input, signal }) => {
        if (!method) throw new KodaError(missing, { detail: path });
        return method(input, { signal: signal ?? NEVER });
      });
    }
    const groups = (given ?? {}) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(node as object).map(([name, child]) => [
        name,
        walk(child, groups[name], path ? `${path}.${name}` : name),
      ]),
    );
  };
  return walk(contract, services, '') as AnyRouter;
}
