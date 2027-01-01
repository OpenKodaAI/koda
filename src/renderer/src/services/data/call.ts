import type { KodaClient } from '@koda/contracts/rpc';
import type { ProcedurePath } from '../procedures';

export interface CallOptions {
  signal?: AbortSignal;
}

export type RawCall = (input: unknown, options?: CallOptions) => Promise<unknown>;

/** The client function at `path` (`agents.get` → `client.agents.get`). */
export function procedureCall(client: KodaClient, path: ProcedurePath): RawCall {
  let node: unknown = client;
  for (const segment of path.split('.')) {
    node = (node as Record<string, unknown> | undefined)?.[segment];
  }
  if (typeof node !== 'function') throw new TypeError(`no client function for ${path}`);
  const fn = node as RawCall;
  return (input, options) => fn(input, options);
}
