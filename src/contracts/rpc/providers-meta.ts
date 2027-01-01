import { defineAccessFor, type ProcedureMeta } from '../procedure-meta';
import type { SetDefaultInput, providersContract } from './providers';
import { setDefaultAccess, type DefaultsAccessRow } from './providers-access';

/**
 * Metadata of `providers.*` (L04 §3, L01 §3.2). Re-exported by `rpc/providers.ts`.
 *
 * Every command publishes `providers`; queries depend on it (and `modelUsage` on `agents`). None
 * is `sensitive`: keys never travel as values. `heavy` is not used: in L01 §3.2 it moves a query to
 * a read worker, and the slow procedures here are commands waiting on the network, which get a
 * `timeoutMs` instead: `test` = the largest `providers.testTimeoutSeconds` (60 s) + 5 s; sync and
 * discovery 20 s; the catalogue refresh 30 s.
 */

const SINCE = '0.3';
/** Inputs that are a few ids and short strings. */
const SMALL_INPUT = 4_096;
const providers = () => ['providers'] as const;

const query = {
  kind: 'query',
  access: 'remote-allowed',
  scope: 'read',
  since: SINCE,
  topics: providers,
} as const;
const local = { kind: 'command', access: 'local-only', since: SINCE } as const;
const remote = {
  kind: 'command',
  access: 'remote-allowed',
  scope: 'manage',
  since: SINCE,
} as const;

export const providersMeta = {
  'providers.subscriptionOptions': {
    kind: 'query',
    since: '0.7',
    access: 'local-only',
    topics: () => ['providers', 'settings'],
  },
  'providers.list': query,
  'providers.models': query,
  'providers.catalogue': query,
  'providers.profile': query,
  'providers.resolveEffort': query,
  'providers.defaults': query,
  /** Lists the agents that name a model, so it also depends on `agents`. */
  'providers.modelUsage': { ...query, topics: () => ['providers', 'agents'] },
  'providers.addConnection': { ...local, maxInputBytes: 16_384 },
  /** Setting the same fields again changes nothing. */
  'providers.updateConnection': { ...local, idempotent: true, maxInputBytes: 16_384 },
  'providers.removeConnection': { ...local, maxInputBytes: SMALL_INPUT },
  'providers.addCredential': { ...local, maxInputBytes: SMALL_INPUT },
  'providers.updateCredential': { ...local, idempotent: true, maxInputBytes: SMALL_INPUT },
  'providers.setDefaultCredential': { ...local, idempotent: true, maxInputBytes: SMALL_INPUT },
  'providers.removeCredential': { ...local, maxInputBytes: SMALL_INPUT },
  /** Spends one call on the provider (L04 §5.5), so a device needs an approval (M3). */
  'providers.test': {
    kind: 'command',
    access: 'remote-with-approval',
    scope: 'manage',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
    timeoutMs: 65_000,
  },
  'providers.syncModels': { ...remote, maxInputBytes: SMALL_INPUT, timeoutMs: 20_000 },
  'providers.setModelEnabled': { ...remote, idempotent: true, maxInputBytes: SMALL_INPUT },
  'providers.discoverLocal': {
    ...local,
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
    timeoutMs: 20_000,
  },
  'providers.pullModel': { ...local, maxInputBytes: SMALL_INPUT },
  'providers.pullProgress': { kind: 'stream', access: 'local-only', since: SINCE },
  /** Cancelling a cancelled pull again answers `rpc.not_found`; no state to replay. */
  'providers.cancelPull': { ...local, maxInputBytes: SMALL_INPUT },
  'providers.refreshUsage': {
    ...remote,
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
    timeoutMs: 20_000,
  },
  /** `fast`/`title` local-only; `chat`/`coding` need an approval on a crossing hop (L04 §3). */
  'providers.setDefault': {
    ...remote,
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
    accessFor: defineAccessFor<SetDefaultInput, DefaultsAccessRow | undefined>(setDefaultAccess),
  },
  /** `allowCrossing` is a consent (L04 §5.9): local-only. */
  'providers.setFallback': { ...local, idempotent: true, maxInputBytes: SMALL_INPUT },
  'providers.setDefaultEffort': { ...remote, idempotent: true, maxInputBytes: SMALL_INPUT },
  'providers.setModelOverride': { ...local, idempotent: true, maxInputBytes: 65_536 },
  'providers.setPriceOverride': { ...local, maxInputBytes: 16_384 },
  'providers.refreshCatalogue': {
    ...local,
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
    timeoutMs: 30_000,
  },
} as const satisfies Record<`providers.${keyof typeof providersContract}`, ProcedureMeta>;
