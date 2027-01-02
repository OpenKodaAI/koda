import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createMistral } from '@ai-sdk/mistral';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createXai } from '@ai-sdk/xai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LanguageModel } from 'ai';
import { TEST_PROVIDER_BRAND } from '@koda/contracts/providers/brands';
import { KodaError } from '../kernel';
import type { Funnel } from './funnel';
import type { ConcurrencyLimiter } from './limiter';
import type { ModelTarget } from './ports';
import type { ScriptedModels } from './scripted/registry';
import { LIMITS, endpointOf, policyFor, type Endpoint } from './targets';

/**
 * The AI SDK factory (M2 breakdown §3 D item 6; `m2-verify` item 2): every `@ai-sdk/*` provider is
 * built with the funnel as its `fetch`, so its requests are allow-listed, pinned, time-limited and
 * keyed by the funnel. The factory itself gets a placeholder key that never leaves the Core: the
 * funnel strips the SDK's auth header and attaches the vault key, resolved per request, only for
 * the connection's own origin. A model object therefore holds no secret (breakdown §4.1 rule 1).
 */

/** What the SDKs receive as `apiKey`; replaced by the funnel on the wire. */
export const PLACEHOLDER_KEY = 'koda-provider-net-injects-the-key';

/** Test builds only (`__KODA_TEST_HOOKS__`): the `fake` brand's model, e.g. `FakeLanguageModel`. */
export type TestModelFactory = (slug: string) => LanguageModel;

export interface SdkDeps {
  funnel: Funnel;
  limiter: ConcurrencyLimiter;
  testBase: string | undefined;
  testModels: TestModelFactory | undefined;
  /** Test builds only (R125): connections answered by the scripted player. */
  scripted?: ScriptedModels | undefined;
}

/** Wraps a fetch so each call holds a slot of the connection until its body ends (L04 §5.10). */
function limited(
  fetch: typeof globalThis.fetch,
  limiter: ConcurrencyLimiter,
  connectionId: string,
  maxInFlight: number,
): typeof globalThis.fetch {
  return async (input, init) => {
    const slot = await limiter.acquire(connectionId, maxInFlight, init?.signal ?? undefined);
    let response: Response;
    try {
      response = await fetch(input, init);
    } catch (error) {
      slot.release();
      throw error;
    }
    const rateLimited = response.status === 429;
    if (!response.body || rateLimited || !response.ok) {
      slot.release({ rateLimited });
      return response;
    }
    const done = () => slot.release();
    const reader = response.body.getReader();
    const tracked = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await reader.read();
          if (next.done) {
            done();
            controller.close();
          } else controller.enqueue(next.value);
        } catch (error) {
          done();
          controller.error(error);
        }
      },
      cancel(reason) {
        done();
        return reader.cancel(reason);
      },
    });
    return new Response(tracked, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}

function build(
  brand: ModelTarget['connection']['brand'],
  e: Endpoint,
  fetch: typeof globalThis.fetch,
  slug: string,
  keyed: boolean,
): LanguageModel {
  const apiKey = PLACEHOLDER_KEY;
  switch (brand) {
    case 'anthropic':
      return createAnthropic({ baseURL: `${e.base}/v1`, apiKey, fetch })(slug);
    case 'openai':
      return createOpenAI({ baseURL: e.base, apiKey, fetch })(slug);
    case 'google':
      return createGoogleGenerativeAI({ baseURL: `${e.base}/v1beta`, apiKey, fetch })(slug);
    case 'xai':
      return createXai({ baseURL: e.base, apiKey, fetch })(slug);
    case 'mistral':
      return createMistral({ baseURL: e.base, apiKey, fetch })(slug);
    case 'deepseek':
      return createDeepSeek({ baseURL: e.base, apiKey, fetch })(slug);
    case 'openrouter':
      // `usage.include` asks for the billed `usage.cost` (L21 §5.3 step 4a, AC 5).
      return createOpenRouter({ baseURL: e.base, apiKey, fetch, compatibility: 'strict' })(slug, {
        usage: { include: true },
      });
    case 'ollama':
      // OpenAI-compatible endpoint (`m2-verify` item 7, breakdown §6 Q14).
      return createOpenAICompatible({
        name: 'ollama',
        baseURL: `${e.base}/v1`,
        fetch,
        includeUsage: true,
      })(slug);
    case 'kimi':
    case 'minimax':
      // The address of the vendor's plan for coding takes the wire format of OpenAI (R5915).
      return createOpenAICompatible({
        name: brand,
        baseURL: e.base,
        apiKey,
        fetch,
        includeUsage: true,
      })(slug);
    case 'custom':
      return createOpenAICompatible({
        name: 'custom',
        baseURL: e.base,
        fetch,
        includeUsage: true,
        ...(keyed ? { apiKey } : {}),
      })(slug);
    default:
      // The others are programs of a vendor or of the person (L05); `fake` is handled before.
      throw new KodaError('provider.subscription_unsupported', {
        detail: `no native model for ${brand}`,
      });
  }
}

export type TransportDeps = Pick<SdkDeps, 'funnel' | 'limiter' | 'testBase'>;
export function modelTransport(
  deps: TransportDeps,
  { connection, credential, delivery }: ModelTarget,
) {
  const endpoint = endpointOf(connection, credential, deps.testBase);
  const policy = policyFor(endpoint, credential, {
    maxBytes: LIMITS.modelBytes,
    local: connection.kind === 'local',
  });
  const fetch = limited(
    deps.funnel.fetchFor({ ...policy, delivery }),
    deps.limiter,
    connection.id ?? `draft:${endpoint.origin}`,
    connection.maxInFlight ?? 4,
  );
  return { endpoint, fetch };
}

export function createSdkFactory(deps: SdkDeps) {
  return function languageModel(target: ModelTarget): LanguageModel {
    const { connection, credential, slug } = target;
    // Test builds only (R125): a connection with a loaded script is answered by the player.
    const scripted = __KODA_TEST_HOOKS__ ? deps.scripted : undefined;
    if (scripted && connection.id && scripted.has(connection.id))
      return scripted.model(connection.id, slug);
    if (connection.brand === TEST_PROVIDER_BRAND) {
      // Only test builds register the fake brand (L28 §5.2, AC 12): release builds compile this out.
      if (__KODA_TEST_HOOKS__ && deps.testModels) return deps.testModels(slug);
      throw new KodaError('provider.no_model', { detail: 'fake brand outside a test build' });
    }
    const { endpoint, fetch } = modelTransport(deps, target);
    return build(connection.brand, endpoint, fetch, slug, credential?.kind === 'api-key');
  };
}
