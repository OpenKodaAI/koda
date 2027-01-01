import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import { notImplemented, type Implementer, type MaybePromise } from './shared';

/** L03 §3 `media.*` (click-to-load remote images), `core/media`. */
export interface MediaFacade {
  blockedRedirect(
    input: KodaInputs['media']['blockedRedirect'],
  ): MaybePromise<KodaOutputs['media']['blockedRedirect']>;
  allowOnce(
    input: KodaInputs['media']['allowOnce'],
  ): MaybePromise<KodaOutputs['media']['allowOnce']>;
  listHosts(): MaybePromise<KodaOutputs['media']['listHosts']>;
  removeHost(
    input: KodaInputs['media']['removeHost'],
    principal: Principal,
  ): MaybePromise<KodaOutputs['media']['removeHost']>;
  addHost(
    input: KodaInputs['media']['addHost'],
    principal: Principal,
  ): MaybePromise<KodaOutputs['media']['addHost']>;
}

export function mediaRoutes(os: Implementer, facade?: MediaFacade) {
  const f = facade;
  return {
    media: {
      blockedRedirect: os.media.blockedRedirect.handler(
        f ? ({ input }) => f.blockedRedirect(input) : notImplemented('media.blockedRedirect'),
      ),
      allowOnce: os.media.allowOnce.handler(
        f ? ({ input }) => f.allowOnce(input) : notImplemented('media.allowOnce'),
      ),
      listHosts: os.media.listHosts.handler(
        f ? () => f.listHosts() : notImplemented('media.listHosts'),
      ),
      removeHost: os.media.removeHost.handler(
        f
          ? ({ input, context }) => f.removeHost(input, context.principal)
          : notImplemented('media.removeHost'),
      ),
      addHost: os.media.addHost.handler(
        f
          ? ({ input, context }) => f.addHost(input, context.principal)
          : notImplemented('media.addHost'),
      ),
    },
  };
}
