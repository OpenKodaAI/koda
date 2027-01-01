import type * as z from 'zod';
import type { providersContract, PullFrameSchema } from '@koda/contracts/rpc/providers';
import type { RpcContext } from '../context';
import { notImplemented, type Implementer, type MaybePromise } from './shared';

/**
 * Package B (L04, M2): connections, credentials, the connection test, model sync, local discovery,
 * pulls and usage windows, served by `core/providers`. The catalogue procedures are in
 * `routes/catalogue.ts` (package A) and the defaults in `routes/model-policy.ts` (package C);
 * `router.ts` merges the three under `providers`. A facade that is `undefined` keeps the stubs.
 */

type Contract = typeof providersContract;
export type ProvidersPath = keyof Contract;
/** A procedure's parsed input (defaults applied). */
export type ProvidersInput<K extends ProvidersPath> = z.output<
  NonNullable<Contract[K]['~orpc']['inputSchema']>
>;
/** A procedure's output as the handler returns it. */
export type ProvidersOutput<K extends ProvidersPath> = z.input<
  NonNullable<Contract[K]['~orpc']['outputSchema']>
>;
/** One frame of `providers.pullProgress`. */
export type PullFrame = z.input<typeof PullFrameSchema>;

/** A handler of one procedure: parsed input and the caller's context in, the output out. */
export type ProvidersHandler<K extends ProvidersPath> = (
  input: ProvidersInput<K>,
  context: RpcContext,
) => MaybePromise<ProvidersOutput<K>>;

export interface ProvidersFacade {
  list: ProvidersHandler<'list'>;
  models: ProvidersHandler<'models'>;
  addConnection: ProvidersHandler<'addConnection'>;
  updateConnection: ProvidersHandler<'updateConnection'>;
  removeConnection: ProvidersHandler<'removeConnection'>;
  addCredential: ProvidersHandler<'addCredential'>;
  updateCredential: ProvidersHandler<'updateCredential'>;
  setDefaultCredential: ProvidersHandler<'setDefaultCredential'>;
  removeCredential: ProvidersHandler<'removeCredential'>;
  test: ProvidersHandler<'test'>;
  syncModels: ProvidersHandler<'syncModels'>;
  setModelEnabled: ProvidersHandler<'setModelEnabled'>;
  discoverLocal: ProvidersHandler<'discoverLocal'>;
  pullModel: ProvidersHandler<'pullModel'>;
  pullProgress(jobId: string, signal: AbortSignal | undefined): AsyncGenerator<PullFrame>;
  cancelPull: ProvidersHandler<'cancelPull'>;
  refreshUsage: ProvidersHandler<'refreshUsage'>;
}

function stubs(os: Implementer) {
  const p = os.providers;
  return {
    list: p.list.handler(notImplemented('providers.list')),
    models: p.models.handler(notImplemented('providers.models')),
    addConnection: p.addConnection.handler(notImplemented('providers.addConnection')),
    updateConnection: p.updateConnection.handler(notImplemented('providers.updateConnection')),
    removeConnection: p.removeConnection.handler(notImplemented('providers.removeConnection')),
    addCredential: p.addCredential.handler(notImplemented('providers.addCredential')),
    updateCredential: p.updateCredential.handler(notImplemented('providers.updateCredential')),
    setDefaultCredential: p.setDefaultCredential.handler(
      notImplemented('providers.setDefaultCredential'),
    ),
    removeCredential: p.removeCredential.handler(notImplemented('providers.removeCredential')),
    test: p.test.handler(notImplemented('providers.test')),
    syncModels: p.syncModels.handler(notImplemented('providers.syncModels')),
    setModelEnabled: p.setModelEnabled.handler(notImplemented('providers.setModelEnabled')),
    discoverLocal: p.discoverLocal.handler(notImplemented('providers.discoverLocal')),
    pullModel: p.pullModel.handler(notImplemented('providers.pullModel')),
    pullProgress: p.pullProgress.handler(notImplemented('providers.pullProgress')),
    cancelPull: p.cancelPull.handler(notImplemented('providers.cancelPull')),
    refreshUsage: p.refreshUsage.handler(notImplemented('providers.refreshUsage')),
  };
}

export function providersRoutes(os: Implementer, facade: ProvidersFacade | undefined) {
  if (!facade) return stubs(os);
  const f = facade;
  const p = os.providers;
  return {
    list: p.list.handler(({ input, context }) => f.list(input, context)),
    models: p.models.handler(({ input, context }) => f.models(input, context)),
    addConnection: p.addConnection.handler(({ input, context }) => f.addConnection(input, context)),
    updateConnection: p.updateConnection.handler(({ input, context }) =>
      f.updateConnection(input, context),
    ),
    removeConnection: p.removeConnection.handler(({ input, context }) =>
      f.removeConnection(input, context),
    ),
    addCredential: p.addCredential.handler(({ input, context }) => f.addCredential(input, context)),
    updateCredential: p.updateCredential.handler(({ input, context }) =>
      f.updateCredential(input, context),
    ),
    setDefaultCredential: p.setDefaultCredential.handler(({ input, context }) =>
      f.setDefaultCredential(input, context),
    ),
    removeCredential: p.removeCredential.handler(({ input, context }) =>
      f.removeCredential(input, context),
    ),
    test: p.test.handler(({ input, context }) => f.test(input, context)),
    syncModels: p.syncModels.handler(({ input, context }) => f.syncModels(input, context)),
    setModelEnabled: p.setModelEnabled.handler(({ input, context }) =>
      f.setModelEnabled(input, context),
    ),
    discoverLocal: p.discoverLocal.handler(({ input, context }) => f.discoverLocal(input, context)),
    pullModel: p.pullModel.handler(({ input, context }) => f.pullModel(input, context)),
    pullProgress: p.pullProgress.handler(async function* ({ input, signal }) {
      yield* f.pullProgress(input.jobId, signal);
    }),
    cancelPull: p.cancelPull.handler(({ input, context }) => f.cancelPull(input, context)),
    refreshUsage: p.refreshUsage.handler(({ input, context }) => f.refreshUsage(input, context)),
  };
}
