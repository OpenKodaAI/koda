import { brandInfo } from '@koda/contracts/providers/brands';
import type { CredentialKind } from '@koda/contracts/entities/provider';
import type { UsageSource } from '@koda/contracts/entities/usage';
import type {
  ListedModel as NetListedModel,
  ModelTarget,
  NetConnection,
  NetCredential,
  ProviderNet as NetModule,
} from '../provider-net';
import type { ListedModel, NetTarget, ProviderNet } from './ports';

/**
 * This module's `ProviderNet` port over provider-net's (M2 breakdown §3 D). Provider-net takes a
 * connection and a credential; this module speaks in `NetTarget`s built from its rows. The key
 * stays a `secret://` reference on both sides (§4.1 rule 1).
 */

export type NetPeer = Pick<
  NetModule,
  'probe' | 'listModels' | 'discoverLocal' | 'pull' | 'openRouterKey' | 'keyOrigin' | 'checkBaseUrl'
>;

/** `catalog` | `custom` | `local` of L04 §5.1, as provider-net picks its probe and listing. */
function kindOf(target: NetTarget): NetConnection['kind'] {
  if (target.credentialKind === 'local') return 'local';
  return target.brand === 'custom' ? 'custom' : 'catalog';
}

/**
 * A base URL equal to the brand default travels as `null` ("the brand default"), so a test build's
 * `KODA_TEST_PROVIDER_BASE` replaces it the same way for stored rows and drafts (L28 §5.3).
 */
export function connectionOf(target: NetTarget): NetConnection {
  const fallback = brandInfo(target.brand).defaultBaseUrl;
  return {
    id: target.connectionId,
    brand: target.brand,
    baseUrl: target.baseUrl === fallback ? null : target.baseUrl,
    kind: kindOf(target),
  };
}

export function credentialOf(target: NetTarget): NetCredential {
  return { id: target.credentialId, kind: target.credentialKind, secretRef: target.secret };
}

/** L21 §2.1 `source` of a call on a credential of this kind. */
export function sourceOf(kind: CredentialKind): UsageSource {
  if (kind === 'local') return 'local';
  return kind === 'cli' ? 'subscription' : 'api';
}

function listedOf(m: NetListedModel): ListedModel {
  return {
    slug: m.slug,
    ...(m.name !== undefined ? { name: m.name } : {}),
    ...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
    ...(m.maxOutput !== undefined ? { maxOutput: m.maxOutput } : {}),
    ...(m.efforts !== undefined ? { efforts: m.efforts } : {}),
    ...(m.tools !== undefined ? { tools: m.tools } : {}),
    ...(m.vision !== undefined ? { vision: m.vision } : {}),
    ...(m.webSearch !== undefined ? { webSearch: m.webSearch } : {}),
    ...(m.thinking !== undefined ? { thinking: m.thinking } : {}),
    ...(m.kind === 'embedding' ? { embedding: true } : {}),
  };
}

function resetOf(value: string | null): 'daily' | 'weekly' | 'monthly' | null {
  return value === 'daily' || value === 'weekly' || value === 'monthly' ? value : null;
}

export function providerNetOf(net: NetPeer): ProviderNet {
  return {
    async probe(target, options) {
      const connection = connectionOf(target);
      const credential = credentialOf(target);
      const fallback = options.fallback;
      const oneTokenModel: ModelTarget | undefined = fallback && {
        modelId:
          target.connectionId === null ? fallback.slug : `${target.connectionId}:${fallback.slug}`,
        slug: fallback.slug,
        profile: fallback.profile,
        connection,
        credential,
        source: sourceOf(target.credentialKind),
      };
      const result = await net.probe({
        connection,
        credential,
        timeoutMs: options.timeoutMs,
        oneTokenModel,
      });
      if (!result.ok) throw result.error;
      const key = result.openRouterKey;
      return {
        latencyMs: result.latencyMs,
        models: result.models,
        ...(key
          ? {
              openRouterKey: {
                limit: key.limitUsd,
                usage: key.usageUsd,
                limitReset: resetOf(key.limitReset),
              },
            }
          : {}),
      };
    },
    async listModels(target) {
      const listed = await net.listModels(connectionOf(target), credentialOf(target));
      return listed.map(listedOf);
    },
    async discoverLocal() {
      const servers = await net.discoverLocal();
      return servers.map((s) => ({
        server: s.server,
        baseUrl: s.baseUrl,
        models: s.models.length,
      }));
    },
    pull(target, slug, onProgress, signal) {
      return net.pull(connectionOf(target), slug, {
        signal,
        onProgress: (p) =>
          onProgress({ completedBytes: p.completedBytes ?? 0, totalBytes: p.totalBytes }),
      });
    },
    keyOrigin: (target) => net.keyOrigin(connectionOf(target)),
    checkBaseUrl(raw, options) {
      const { url, origin, loopback } = net.checkBaseUrl(raw, options);
      return { url, origin, loopback };
    },
    async openRouterKey(target) {
      const key = await net.openRouterKey(connectionOf(target), credentialOf(target));
      return { limit: key.limitUsd, usage: key.usageUsd, limitReset: resetOf(key.limitReset) };
    },
  };
}
