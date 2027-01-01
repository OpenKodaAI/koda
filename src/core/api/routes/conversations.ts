import type * as z from 'zod';
import type { Principal } from '@koda/contracts/principal';
import type { KodaOutputs } from '@koda/contracts/rpc';
import type {
  CreateInputSchema,
  ListInputSchema,
  MarkReadInputSchema,
  StatusInputSchema,
  UpdateAccessRow,
  UpdateInput,
} from '@koda/contracts/rpc/conversations';
import { notImplemented, type Implementer, type MaybePromise } from './shared';

type Out = KodaOutputs['conversations'];

/**
 * Package P6 (L06 M1 subset): `conversations.*`, served by `core/engine`'s conversations service.
 * `list` is also the `system.boot.sidebar.conversations` part (L01 §3.3).
 */
export interface ConversationsFacade {
  /** `conversations.list` with parsed input; the boot aggregator asks for the first page. */
  list(input: ConversationListInput, principal: Principal): MaybePromise<Out['list']>;
  detail(id: string): MaybePromise<Out['get']>;
  createFromRpc(input: ConversationCreateInput, principal: Principal): MaybePromise<Out['create']>;
  update(input: UpdateInput, principal: Principal): MaybePromise<Out['update']>;
  markRead(input: ConversationMarkReadInput, principal: Principal): MaybePromise<Out['markRead']>;
  markUnread(id: string, principal: Principal): MaybePromise<Out['markUnread']>;
  finish(input: ConversationStatusInput, principal: Principal): MaybePromise<Out['finish']>;
  archive(input: ConversationStatusInput, principal: Principal): MaybePromise<Out['archive']>;
  reopen(input: ConversationStatusInput, principal: Principal): MaybePromise<Out['reopen']>;
  remove(id: string, principal: Principal): MaybePromise<Out['delete']>;
  /**
   * The stored row of `conversations.update`'s `accessFor` (L01 §3.2, L06 §3.2); the RPC guards'
   * `accessLoader` answers `conversations.update` with it.
   */
  updateAccessRow(id: string): UpdateAccessRow | undefined;
}

/** `conversations.list` input after parsing (defaults applied). */
export type ConversationListInput = z.output<typeof ListInputSchema>;
export type ConversationCreateInput = z.output<typeof CreateInputSchema>;
export type ConversationMarkReadInput = z.output<typeof MarkReadInputSchema>;
export type ConversationStatusInput = z.output<typeof StatusInputSchema>;

export function conversationsRoutes(
  os: Implementer,
  conversations: ConversationsFacade | undefined,
) {
  const c = os.conversations;
  const f = conversations;
  // Without the engine (a router built for a test), every handler stays the `rpc.not_found` stub.
  return {
    conversations: {
      list: c.list.handler(
        f
          ? ({ input, context }) => f.list(input, context.principal)
          : notImplemented('conversations.list'),
      ),
      get: c.get.handler(
        f ? ({ input }) => f.detail(input.id) : notImplemented('conversations.get'),
      ),
      create: c.create.handler(
        f
          ? ({ input, context }) => f.createFromRpc(input, context.principal)
          : notImplemented('conversations.create'),
      ),
      update: c.update.handler(
        f
          ? ({ input, context }) => f.update(input, context.principal)
          : notImplemented('conversations.update'),
      ),
      markRead: c.markRead.handler(
        f
          ? ({ input, context }) => f.markRead(input, context.principal)
          : notImplemented('conversations.markRead'),
      ),
      markUnread: c.markUnread.handler(
        f
          ? ({ input, context }) => f.markUnread(input.id, context.principal)
          : notImplemented('conversations.markUnread'),
      ),
      finish: c.finish.handler(
        f
          ? ({ input, context }) => f.finish(input, context.principal)
          : notImplemented('conversations.finish'),
      ),
      archive: c.archive.handler(
        f
          ? ({ input, context }) => f.archive(input, context.principal)
          : notImplemented('conversations.archive'),
      ),
      reopen: c.reopen.handler(
        f
          ? ({ input, context }) => f.reopen(input, context.principal)
          : notImplemented('conversations.reopen'),
      ),
      delete: c.delete.handler(
        f
          ? ({ input, context }) => f.remove(input.id, context.principal)
          : notImplemented('conversations.delete'),
      ),
    },
  };
}
