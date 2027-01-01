import type { KodaOutputs } from '@koda/contracts/rpc';
import { notImplemented, type Implementer, type MaybePromise } from './shared';

/**
 * Package X (L07 M3): `chat.slashCommands`, served by `core/context`. A facade that is `undefined`
 * (a router built for a test) keeps the `rpc.not_found` stub.
 */
export interface ContextFacade {
  slashCommands(input: {
    conversationId: string;
  }): MaybePromise<KodaOutputs['chat']['slashCommands']>;
}

export function contextRoutes(os: Implementer, facade?: ContextFacade) {
  const f = facade;
  return {
    chat: {
      slashCommands: os.chat.slashCommands.handler(
        f ? ({ input }) => f.slashCommands(input) : notImplemented('chat.slashCommands'),
      ),
    },
  };
}
