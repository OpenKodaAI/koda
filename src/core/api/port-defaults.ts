import { KodaError } from '../kernel';
import type { HostBridge, RpcGuards } from './ports';
import { createStreamRegistry } from './streams';

/** The bridge of a Core without a host (headless): every call fails `core.no_host`. */
export const noHostBridge: HostBridge = {
  call(method) {
    return Promise.reject(new KodaError('core.no_host', { detail: method }));
  },
};

/**
 * Guards that let every call through: no idempotency store, no rate limit, a stream registry
 * with the L01 §5.7 limits. No paired devices or host links exist in M1, so no remote principal
 * holds a scope (fail closed). `compose` replaces idempotency and the rate limit with the real
 * ones; `scopes` (L24, M10), `accessLoader` (owning modules) and `disk` (P3) stay these.
 */
export function passThroughGuards(): RpcGuards {
  return {
    scopes: { scopesOf: () => [] },
    accessLoader: { load: () => Promise.resolve(undefined) },
    idempotency: {
      lookup: () => Promise.resolve(undefined),
      within: (_args, fn) => fn(),
      record: () => undefined,
      release: () => undefined,
    },
    streams: createStreamRegistry(),
    disk: { state: () => 'ok' },
    rateLimit: { take: () => null },
  };
}
