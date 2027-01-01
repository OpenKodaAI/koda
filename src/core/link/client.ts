import type { AnyContractRouter, ContractRouterClient } from '@orpc/contract';
import { createORPCClient, ORPCError, type ClientLink } from '@orpc/client';
import { RPCLink } from '@orpc/client/websocket';
import { linkMeta, linkTimeoutMs, type LinkPath } from '@koda/contracts/link/meta';
import { KodaErrorSchema } from '@koda/contracts/schemas/error';
import { asKodaError, KodaError, type Clock, type KodaErrorCode } from '../kernel';
import { LINK_SERIALIZERS } from './bytes';
import type { LinkChannel } from './channel';

/** What a caller may say about one call. */
export interface LinkCallContext {
  /** For the calls whose time depends on an approval or a page. */
  timeoutMs?: number;
}
export type LinkClient<T extends AnyContractRouter> = ContractRouterClient<T, LinkCallContext>;

/** The answer did not have the shape of the contract. Its values are not in the error. */
export class BadAnswer extends KodaError {
  constructor(path: string) {
    super('rpc.invalid_input', { detail: `answer of ${path}` });
  }
}

/** What the other side reported. An error is input too, so its shape is checked. */
function reported(error: unknown, gone: () => KodaError | undefined): KodaError {
  if (error instanceof KodaError) return error;
  if (error instanceof ORPCError) {
    const parsed = KodaErrorSchema.safeParse(error.data);
    if (!parsed.success) return new KodaError('core.internal', { detail: 'from the other Core' });
    const { message, detail: _detail, cause, ...rest } = parsed.data;
    const params = message.params;
    return KodaError.fromJSON({
      ...rest,
      message: { key: message.key, ...(params ? { params } : {}) },
      ...(cause ? { cause } : {}),
    });
  }
  return gone() ?? asKodaError(error);
}

/**
 * Typed calls over one link. Each has the time of its row in L24b §3.2, and each answer and each
 * item of a stream is parsed with the contract.
 */
export function linkClient<T extends AnyContractRouter>(
  channel: LinkChannel,
  contract: T,
  deps: { clock: Clock; /** What a call says when the link ends. */ gone: KodaErrorCode },
): LinkClient<T> {
  type Options = ConstructorParameters<typeof RPCLink<LinkCallContext>>[0];
  const rpc = new RPCLink<LinkCallContext>({
    // It uses four members of a WebSocket, and `CallSocket` has these.
    websocket: channel.calls as unknown as Options['websocket'],
    customJsonSerializers: LINK_SERIALIZERS,
  });
  const gone = () => (channel.calls.readyState === 1 ? undefined : new KodaError(deps.gone));

  const link: ClientLink<LinkCallContext> = {
    async call(path, input, options) {
      const name = path.join('.');
      const schema = outputOf(contract, path);
      if (!Object.hasOwn(linkMeta, name) || !schema) throw new KodaError('rpc.not_found');
      const lost = gone();
      if (lost) throw lost;
      const ms = options.context.timeoutMs ?? linkTimeoutMs(name as LinkPath);
      const stop = new AbortController();
      const cancelled = () => stop.abort(new KodaError('rpc.cancelled'));
      if (options.signal?.aborted) cancelled();
      options.signal?.addEventListener('abort', cancelled, { once: true });
      const cancel =
        ms === null
          ? () => undefined
          : deps.clock.setTimer(ms, () => stop.abort(new KodaError('rpc.timeout')));
      try {
        const answer = await rpc.call(path, input, { ...options, signal: stop.signal });
        const parsed = await schema['~standard'].validate(answer);
        if (parsed.issues) throw new BadAnswer(name);
        return parsed.value;
      } catch (error) {
        throw stop.signal.aborted ? asKodaError(stop.signal.reason) : reported(error, gone);
      } finally {
        cancel();
        // A stream goes on after its first answer, so its caller can still end it.
        if (linkMeta[name as LinkPath].kind !== 'stream')
          options.signal?.removeEventListener('abort', cancelled);
      }
    },
  };
  return createORPCClient(link);
}

interface Output {
  '~standard': { validate(value: unknown): Validated | Promise<Validated> };
}
type Validated =
  { value: unknown; issues?: undefined } | { issues: readonly unknown[]; value?: unknown };

function outputOf(contract: AnyContractRouter, path: readonly string[]): Output | undefined {
  let at: unknown = contract;
  for (const part of path) {
    if (typeof at !== 'object' || at === null || !Object.hasOwn(at, part)) return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return (at as { '~orpc'?: { outputSchema?: Output } } | undefined)?.['~orpc']?.outputSchema;
}
