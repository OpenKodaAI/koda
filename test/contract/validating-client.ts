import { getEventIteratorSchemaDetails } from '@orpc/contract';
import type * as z from 'zod';
import { observe } from './observations';
import type { Leg, Observation } from './matrix';
import { KodaError, toKodaError } from '@koda/contracts/errors';
import { contract, meta, type KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';

type Fn = (input: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>;
type Schema = z.ZodType;

/** One observed call: what the suites read to compare the two backends. */
export interface ObservedCall {
  path: string;
  input: unknown;
  output?: unknown;
  error?: KodaError;
}

/** A schema violation on either side of a call: a contract bug, never an expected error. */
export class ContractViolation extends Error {
  constructor(
    readonly path: string,
    readonly side: 'input' | 'output' | 'frame',
    readonly issues: unknown,
  ) {
    super(`${path}: ${side} does not match the contract: ${JSON.stringify(issues)}`);
    this.name = 'ContractViolation';
  }
}

interface ProcedureSchemas {
  input: Schema;
  output: Schema;
  frame: Schema | undefined;
}

function schemasOf(path: string): ProcedureSchemas {
  let node: unknown = contract;
  for (const segment of path.split('.')) node = (node as Record<string, unknown>)[segment];
  const def = (node as { '~orpc': { inputSchema: Schema; outputSchema: Schema } })['~orpc'];
  const details = getEventIteratorSchemaDetails(
    def.outputSchema as Parameters<typeof getEventIteratorSchemaDetails>[0],
  );
  return {
    input: def.inputSchema,
    output: def.outputSchema,
    frame: details?.yields as Schema | undefined,
  };
}

function check(
  path: string,
  side: ContractViolation['side'],
  schema: Schema,
  value: unknown,
): void {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ContractViolation(path, side, parsed.error.issues);
}

async function* validatedFrames(
  path: string,
  frames: AsyncIterator<unknown>,
  schema: Schema,
  observation: Observation,
): AsyncGenerator<unknown, void, undefined> {
  try {
    for (;;) {
      const next = await frames.next();
      if (next.done) {
        if (observation.result === 'open') observation.result = 'empty';
        return;
      }
      check(path, 'frame', schema, next.value);
      observation.result = 'frame';
      yield next.value;
    }
  } catch (error) {
    // A stream can reject on the first read instead of at creation.
    if (observation.result === 'open' && !(error instanceof ContractViolation)) {
      observation.result = 'error';
      observation.code = toKodaError(error).code;
    }
    throw error;
  } finally {
    await frames.return?.();
  }
}

/** Whether the backend offers a procedure, by its own `system.hello` (L30 AC 2), asked once. */
function offeredBy(inner: KodaClient): (path: string) => Promise<boolean> {
  let names: Promise<ReadonlySet<string>> | undefined;
  return async (path) => {
    names ??= inner.system
      .hello({ contractVersion: CONTRACT_VERSION, client: { kind: 'dev', version: '1' } })
      .then(
        ({ capabilities }) => new Set(capabilities.map((name) => name.split('@')[0] ?? name)),
        () => new Set<string>(),
      );
    return (await names).has(path);
  };
}

/**
 * Wraps a client (the mock Core, or a real Core over dev attach) so that every input and output is
 * parsed with the contract's Zod schemas (L28 §5.4): the mock imports no Zod, so this is where
 * its shapes are checked. Inputs are validated, then passed on unparsed, as a Core receives them.
 * Every call is recorded in `calls`.
 */
export function validatingClient(
  inner: KodaClient,
  leg: Leg,
): { client: KodaClient; calls: ObservedCall[] } {
  const calls: ObservedCall[] = [];
  const root: Record<string, unknown> = {};
  const offers = offeredBy(inner);
  for (const path of Object.keys(meta)) {
    const segments = path.split('.');
    const name = segments.pop() ?? path;
    let node = root;
    let source: unknown = inner;
    for (const segment of segments) {
      node = (node[segment] ??= {}) as Record<string, unknown>;
      source = (source as Record<string, unknown> | undefined)?.[segment];
    }
    const target = (source as Record<string, Fn> | undefined)?.[name];
    const schemas = schemasOf(path);
    const fn: Fn = async (input, options) => {
      check(path, 'input', schemas.input, input);
      const call: ObservedCall = { path, input };
      calls.push(call);
      const observation = observe(leg, path);
      if (!target) {
        observation.result = 'missing';
        throw new KodaError('rpc.not_found', { detail: path });
      }
      let output: unknown;
      try {
        output = await target(input, options);
      } catch (error) {
        // The real leg's errors arrive as oRPC errors carrying KodaErrorData.
        call.error = toKodaError(error);
        observation.result = 'error';
        observation.code = call.error.code;
        if (call.error.code === 'rpc.not_found' && (await offers(path))) observation.offered = true;
        throw call.error;
      }
      if (schemas.frame) {
        const frames = (output as AsyncIterable<unknown>)[Symbol.asyncIterator]();
        observation.result = 'open';
        return validatedFrames(path, frames, schemas.frame, observation);
      }
      check(path, 'output', schemas.output, output);
      observation.result = 'output';
      call.output = output;
      return output;
    };
    node[name] = fn;
  }
  return { client: root as unknown as KodaClient, calls };
}
