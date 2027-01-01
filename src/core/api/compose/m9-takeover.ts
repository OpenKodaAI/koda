import { AsyncIteratorClass } from '@orpc/contract';
import type { ComputerServices } from '@koda/contracts/rpc/connection-service';
import type { SessionService, TakeoverView } from '../../computer';
import type { Kernel } from './types';

export type TakeoverService = NonNullable<NonNullable<ComputerServices['computer']>['takeover']>;

/** The page while the person has it, as the UI asks for it (L23 §3.2, §5.8). */
export function takeoverService(
  { feed }: Pick<Kernel, 'feed'>,
  view: TakeoverView,
  /** "I'm done", on this computer or on the host that has the page. */
  finish: SessionService['takeOverDone'],
): TakeoverService {
  return {
    view({ computerSessionId }, { clientId, signal }) {
      const own = signal ?? new AbortController().signal;
      const watching = view.open(computerSessionId, clientId, own);
      return new AsyncIteratorClass(
        () => watching.next(),
        async () => void (await watching.return(undefined)),
      );
    },
    async input({ computerSessionId, inputId, event }, { clientId }) {
      await view.input(computerSessionId, clientId, inputId, event);
      return { value: { ok: true }, changeSeq: feed.head() };
    },
    async done({ computerSessionId }, { principal }) {
      const value = await finish(computerSessionId, principal);
      return { value, changeSeq: feed.head() };
    },
  };
}
