import type { ProcedurePath } from '@koda/contracts/rpc';
import type { AccessLoader } from '../ports';

/**
 * The interceptor's `AccessLoader` (L01 §3.2) as a per-path dispatcher: each module that declares
 * an `accessFor` on stored state registers the loader of its procedure. Any other path loads
 * nothing, so its `accessFor` fails closed.
 */
export function accessLoaders(
  loaders: Partial<Record<ProcedurePath, AccessLoader['load']>>,
): AccessLoader {
  return {
    load(path, input, principal) {
      const load = loaders[path];
      return load ? load(path, input, principal) : Promise.resolve(undefined);
    },
  };
}

/** `input.id` when it is a string (the stored row's id of an `update` command). */
export function idOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || !('id' in input)) return undefined;
  return typeof input.id === 'string' ? input.id : undefined;
}
