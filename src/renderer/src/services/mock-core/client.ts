import { KodaError, toKodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';
import { PROCEDURE_PATHS } from '../procedures';
import type { Timers } from '../transport/types';
import type { MockContext, MockHandlers } from './handlers/types';

export interface MockClientOptions {
  handlers: MockHandlers;
  context: Omit<MockContext, 'signal'>;
  timers: Timers;
  latencyMs: number;
  failPaths: ReadonlySet<string>;
  /** Every call, before it runs (the e2e coverage check and tests read it). */
  onCall?: (path: string, input: unknown) => void;
}

interface CallOptions {
  signal?: AbortSignal;
}

function delay(timers: Timers, ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      timers.clearTimeout(handle);
      reject(new KodaError('rpc.cancelled'));
    };
    const handle = timers.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

/** Structured-clones every frame, so the caller never holds the mock's own objects. */
async function* cloned(source: AsyncIterable<unknown>): AsyncGenerator<unknown, void, undefined> {
  for await (const frame of source) yield structuredClone(frame);
}

/**
 * Builds a `KodaClient` over the flat handler map (L30 §5.2): inputs and outputs are
 * structured-cloned, errors are `KodaError`, `?latency=` delays every result and `?fail=` paths
 * fail `core.unavailable`. A procedure without a handler fails `rpc.not_found`, as an
 * unimplemented procedure does on a Core.
 */
export function createMockClient(options: MockClientOptions): KodaClient {
  const root: Record<string, unknown> = {};
  for (const path of PROCEDURE_PATHS) {
    const segments = path.split('.');
    const name = segments.pop() ?? path;
    let node = root;
    for (const segment of segments) node = (node[segment] ??= {}) as Record<string, unknown>;
    node[name] = (input: unknown, callOptions: CallOptions = {}) =>
      call(options, path, input, callOptions);
  }
  return root as unknown as KodaClient;
}

async function call(
  options: MockClientOptions,
  path: string,
  input: unknown,
  callOptions: CallOptions,
) {
  const { signal } = callOptions;
  options.onCall?.(path, input);
  try {
    if (signal?.aborted) throw new KodaError('rpc.cancelled');
    await delay(options.timers, options.latencyMs, signal);
    if (options.context.state.crashed) throw new KodaError('core.unavailable');
    if (options.failPaths.has(path))
      throw new KodaError('core.unavailable', { detail: `?fail=${path}` });
    const handler = options.handlers[path];
    if (!handler) throw new KodaError('rpc.not_found', { detail: path });
    const args = input === undefined ? {} : (structuredClone(input) as Record<string, unknown>);
    const output = await handler(args, { ...options.context, ...(signal ? { signal } : {}) });
    return isAsyncIterable(output) ? cloned(output) : structuredClone(output);
  } catch (error) {
    throw toKodaError(error);
  }
}
