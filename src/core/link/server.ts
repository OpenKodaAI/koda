import type { AnyRouter, Context } from '@orpc/server';
import { ORPCError, ValidationError } from '@orpc/server';
import { RPCHandler } from '@orpc/server/ws';
import { linkMeta, type LinkCallMeta } from '@koda/contracts/link/meta';
import { asKodaError, KodaError, type Clock, type Logger } from '../kernel';
import { LINK_SERIALIZERS } from './bytes';
import type { LinkChannel } from './channel';

const wireError = (error: KodaError) =>
  new ORPCError(error.code, { status: 500, message: error.code, data: error.toJSON() });

function kodaOf(error: unknown): KodaError {
  if (error instanceof ORPCError && error.cause instanceof ValidationError)
    // Which field was wrong says nothing that a caller of this version can use.
    return new KodaError('rpc.invalid_input', { detail: `${error.cause.issues.length} issue(s)` });
  return asKodaError(error);
}

/**
 * Answers the calls of the other side. One line of log for each, never with an input, an output or,
 * for a sensitive call, the text of an error (L24b §3.2).
 */
/** Where a call with secret content failed. The words of the error may repeat the content. */
const placeOf = (error: unknown): string[] =>
  error instanceof Error
    ? (error.stack ?? '')
        .split('\n')
        .filter((line) => line.startsWith('    at '))
        .slice(0, 8)
    : [];

export function serveLink(
  channel: LinkChannel,
  router: AnyRouter,
  options: { clock: Clock; logger: Pick<Logger, 'debug' | 'error'> },
): void {
  const { clock, logger } = options;
  const handler = new RPCHandler<Context>(router, {
    customJsonSerializers: LINK_SERIALIZERS,
    clientInterceptors: [
      async ({ next, path }) => {
        const procedure = path.join('.');
        const meta: LinkCallMeta | undefined = Object.hasOwn(linkMeta, procedure)
          ? linkMeta[procedure as keyof typeof linkMeta]
          : undefined;
        const started = clock.now();
        let code = 'ok';
        try {
          return await next();
        } catch (raw) {
          const error = kodaOf(raw);
          ({ code } = error);
          if (code === 'core.internal')
            logger.error('link call failed', {
              procedure,
              ...(meta?.sensitive ? { stack: placeOf(raw) } : { error: raw }),
            });
          const shown = meta?.sensitive
            ? new KodaError(error.code, {
                retryable: error.retryable,
                ...(error.messageRef.params ? { params: error.messageRef.params } : {}),
              })
            : error;
          throw wireError(shown);
        } finally {
          logger.debug('link call', { procedure, code, ms: clock.now() - started });
        }
      },
    ],
  });
  void handler.upgrade(channel.served as Parameters<typeof handler.upgrade>[0], { context: {} });
}
