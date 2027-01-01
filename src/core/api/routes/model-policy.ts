import { notImplemented, type Implementer } from './shared';
import type { ProvidersHandler } from './providers';

/**
 * Package C (L04 §5.8, §5.9, M2): workspace defaults, fallback and model usage, served by
 * `core/model-policy`. Merged under `providers` in `router.ts`; `providers.setDefault`'s
 * `accessFor` row comes from `compose/access.ts`. A facade that is `undefined` keeps the stubs.
 */
export interface ModelPolicyFacade {
  defaults: ProvidersHandler<'defaults'>;
  modelUsage: ProvidersHandler<'modelUsage'>;
  setDefault: ProvidersHandler<'setDefault'>;
  setFallback: ProvidersHandler<'setFallback'>;
  setDefaultEffort: ProvidersHandler<'setDefaultEffort'>;
}

export function modelPolicyRoutes(os: Implementer, facade: ModelPolicyFacade | undefined) {
  const p = os.providers;
  if (!facade) {
    return {
      defaults: p.defaults.handler(notImplemented('providers.defaults')),
      modelUsage: p.modelUsage.handler(notImplemented('providers.modelUsage')),
      setDefault: p.setDefault.handler(notImplemented('providers.setDefault')),
      setFallback: p.setFallback.handler(notImplemented('providers.setFallback')),
      setDefaultEffort: p.setDefaultEffort.handler(notImplemented('providers.setDefaultEffort')),
    };
  }
  const f = facade;
  return {
    defaults: p.defaults.handler(({ input, context }) => f.defaults(input, context)),
    modelUsage: p.modelUsage.handler(({ input, context }) => f.modelUsage(input, context)),
    setDefault: p.setDefault.handler(({ input, context }) => f.setDefault(input, context)),
    setFallback: p.setFallback.handler(({ input, context }) => f.setFallback(input, context)),
    setDefaultEffort: p.setDefaultEffort.handler(({ input, context }) =>
      f.setDefaultEffort(input, context),
    ),
  };
}
