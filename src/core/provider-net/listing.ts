import type * as z from 'zod';
import { BRANDS, TEST_PROVIDER_BRAND } from '@koda/contracts/providers/brands';
import { PROVIDER_LIMITS } from '@koda/contracts/entities/provider';
import { KodaError, isKodaError } from '../kernel';
import { httpStatusOf, requestJson, type JsonDeps } from './http-json';
import {
  AnthropicListSchema,
  GoogleListSchema,
  LmStudioListSchema,
  OllamaShowSchema,
  OllamaTagsSchema,
  OpenAiListSchema,
  OpenRouterListSchema,
} from './listing-schemas';
import type { ListedModel, NetConnection, NetCredential } from './ports';
import { LIMITS, endpointOf, policyFor, type Endpoint } from './targets';

/**
 * Model listings per brand (L04 §5.1 "Model list from", §5.4 step 1, §5.7; `m2-verify` items 4
 * and 7): at most 2,000 models, 15 s, every body Zod-parsed. The first response's latency is kept
 * for the connection test (§5.5 `latencyMs`).
 */

export const MAX_LISTED = PROVIDER_LIMITS.listedModelsPerConnection;

/** Ollama `/api/show` requests in flight at once during one listing. */
export const SHOW_PARALLEL = 4;

export interface Listing {
  models: ListedModel[];
  latencyMs: number;
}

export interface ListOptions {
  totalMs?: number | undefined;
}

function cap(models: ListedModel[]): ListedModel[] {
  return models.slice(0, MAX_LISTED);
}

function listPath(connection: NetConnection): string {
  if (connection.brand === TEST_PROVIDER_BRAND) return '/models';
  return BRANDS[connection.brand].listModelsPath ?? '/models';
}

type AnthropicEffort = NonNullable<
  z.infer<typeof AnthropicListSchema>['data'][number]['capabilities']
>['effort'];

/** The levels that the vendor states for a model; `undefined` = it does not say. */
function anthropicLevels(effort: AnthropicEffort) {
  if (!effort) return undefined;
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
  return effort.supported ? levels.filter((level) => effort[level]?.supported) : [];
}

export function createListing(deps: JsonDeps & { testBase: string | undefined }) {
  function policy(
    endpoint: Endpoint,
    credential: NetCredential | null,
    options: ListOptions,
    local: boolean,
  ) {
    return policyFor(endpoint, credential, {
      totalMs: options.totalMs ?? LIMITS.listMs,
      maxBytes: LIMITS.listBytes,
      local,
    });
  }

  async function anthropic(e: Endpoint, c: NetCredential | null, o: ListOptions): Promise<Listing> {
    const models: ListedModel[] = [];
    let after: string | undefined;
    let latencyMs = 0;
    for (let page = 0; page < 5 && models.length < MAX_LISTED; page += 1) {
      const query = after ? `&after_id=${encodeURIComponent(after)}` : '';
      const res = await requestJson(
        deps,
        { url: `${e.base}/v1/models?limit=1000${query}` },
        policy(e, c, o, false),
        AnthropicListSchema,
      );
      latencyMs ||= res.latencyMs;
      models.push(
        ...res.value.data.map((m) => ({
          slug: m.id,
          name: m.display_name,
          kind: 'chat' as const,
          // The vendor answers 0 where it states no limit.
          contextWindow: m.max_input_tokens || undefined,
          maxOutput: m.max_tokens || undefined,
          efforts: anthropicLevels(m.capabilities?.effort),
          webSearch: m.capabilities?.server_tools?.web_search.supported,
        })),
      );
      if (!res.value.has_more || !res.value.last_id) break;
      after = res.value.last_id;
    }
    return { models: cap(models), latencyMs };
  }

  async function google(e: Endpoint, c: NetCredential | null, o: ListOptions): Promise<Listing> {
    const models: ListedModel[] = [];
    let token: string | undefined;
    let latencyMs = 0;
    for (let page = 0; page < 5 && models.length < MAX_LISTED; page += 1) {
      const query = token ? `&pageToken=${encodeURIComponent(token)}` : '';
      const res = await requestJson(
        deps,
        { url: `${e.base}/v1beta/models?pageSize=1000${query}` },
        policy(e, c, o, false),
        GoogleListSchema,
      );
      latencyMs ||= res.latencyMs;
      for (const m of res.value.models ?? []) {
        const methods = m.supportedGenerationMethods ?? [];
        const chat = methods.includes('generateContent');
        if (!chat && !methods.includes('embedContent')) continue;
        models.push({
          slug: m.name.replace(/^models\//, ''),
          name: m.displayName,
          contextWindow: m.inputTokenLimit,
          maxOutput: m.outputTokenLimit,
          kind: chat ? 'chat' : 'embedding',
        });
      }
      if (!res.value.nextPageToken) break;
      token = res.value.nextPageToken;
    }
    return { models: cap(models), latencyMs };
  }

  async function openRouter(
    e: Endpoint,
    c: NetCredential | null,
    o: ListOptions,
  ): Promise<Listing> {
    const res = await requestJson(
      deps,
      { url: `${e.base}/models` },
      policy(e, c, o, false),
      OpenRouterListSchema,
    );
    const models = res.value.data.map((m) => ({
      slug: m.id,
      name: m.name,
      contextWindow: m.context_length ?? undefined,
      tools: m.supported_parameters?.includes('tools') ?? undefined,
      thinking: m.supported_parameters?.includes('reasoning') ?? undefined,
      kind: 'chat' as const,
    }));
    return { models: cap(models), latencyMs: res.latencyMs };
  }

  async function ollamaShow(e: Endpoint, slug: string, totalMs: number): Promise<ListedModel> {
    const show = await requestJson(
      deps,
      { url: `${e.base}/api/show`, method: 'POST', body: { model: slug } },
      policy(e, null, { totalMs }, true),
      OllamaShowSchema,
    );
    const caps = show.value.capabilities ?? [];
    const context = Object.entries(show.value.model_info ?? {}).find(([k]) =>
      k.endsWith('.context_length'),
    )?.[1];
    return {
      slug,
      contextWindow:
        typeof context === 'number' &&
        Number.isInteger(context) &&
        context > 0 &&
        context <= 100_000_000
          ? context
          : undefined,
      tools: caps.includes('tools'),
      vision: caps.includes('vision'),
      thinking: caps.includes('thinking'),
      kind: caps.includes('embedding') && !caps.includes('completion') ? 'embedding' : 'chat',
    };
  }

  /**
   * `/api/tags`, then `/api/show` per model, at most `SHOW_PARALLEL` at a time, all inside one
   * deadline (the listing's 15 s). A model whose details did not arrive in time is listed with
   * unknown capabilities rather than holding the sync.
   */
  async function ollama(e: Endpoint, o: ListOptions, details: boolean): Promise<Listing> {
    const deadline = deps.clock.now() + (o.totalMs ?? LIMITS.listMs);
    const res = await requestJson(
      deps,
      { url: `${e.base}/api/tags` },
      policy(e, null, o, true),
      OllamaTagsSchema,
    );
    const names = res.value.models.map((m) => m.name).slice(0, MAX_LISTED);
    const models: ListedModel[] = names.map((slug) => ({ slug, kind: 'chat' }));
    if (!details) return { models, latencyMs: res.latencyMs };
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < names.length; i = next++) {
        const left = deadline - deps.clock.now();
        const slug = names[i];
        if (left <= 0 || slug === undefined) return;
        try {
          models[i] = await ollamaShow(e, slug, left);
        } catch (error) {
          if (deps.clock.now() >= deadline) return;
          throw error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SHOW_PARALLEL, names.length) }, worker));
    return { models, latencyMs: res.latencyMs };
  }

  async function lmStudio(e: Endpoint, o: ListOptions): Promise<Listing | undefined> {
    try {
      const res = await requestJson(
        deps,
        { url: `${e.origin}/api/v0/models` },
        policy(e, null, o, true),
        LmStudioListSchema,
      );
      const models = res.value.data.map((m) => ({
        slug: m.id,
        contextWindow: m.max_context_length,
        vision: m.type === 'vlm',
        loaded: m.state === 'loaded',
        kind: m.type === 'embeddings' ? ('embedding' as const) : ('chat' as const),
      }));
      return { models: cap(models), latencyMs: res.latencyMs };
    } catch (error) {
      // The server answered but has no `/api/v0` (not LM Studio, or an older one): the
      // OpenAI-compatible list below answers. A timeout or a refused connection is final.
      if (
        httpStatusOf(error) !== undefined ||
        (isKodaError(error) && error.code === 'provider.bad_response')
      )
        return undefined;
      throw error;
    }
  }

  async function openAiCompatible(
    e: Endpoint,
    c: NetCredential | null,
    o: ListOptions,
    path: string,
    local: boolean,
  ): Promise<Listing> {
    const res = await requestJson(
      deps,
      { url: `${e.base}${path}` },
      policy(e, c, o, local),
      OpenAiListSchema,
    );
    const models = res.value.data.map((m) => ({
      slug: m.id,
      contextWindow: m.max_context_length,
      tools: m.capabilities?.function_calling,
      vision: m.capabilities?.vision,
    }));
    return { models: cap(models), latencyMs: res.latencyMs };
  }

  /** Lists a connection's models; `details` adds Ollama's per-model `/api/show` (sync, not probes). */
  async function list(
    connection: NetConnection,
    credential: NetCredential | null,
    options: ListOptions & { details?: boolean } = {},
  ): Promise<Listing> {
    const endpoint = endpointOf(connection, credential, deps.testBase);
    const local = connection.kind === 'local';
    switch (connection.brand) {
      case 'anthropic':
        return anthropic(endpoint, credential, options);
      case 'google':
        return google(endpoint, credential, options);
      case 'openrouter':
        return openRouter(endpoint, credential, options);
      case 'ollama':
        return ollama(endpoint, options, options.details ?? true);
      default:
        if (local) {
          // The `/v1/models` fallback gets what is left of the same budget, not a second one.
          const deadline = deps.clock.now() + (options.totalMs ?? LIMITS.listMs);
          const lm = await lmStudio(endpoint, options);
          if (lm) return lm;
          const left = deadline - deps.clock.now();
          if (left <= 0) throw new KodaError('provider.timeout', { detail: 'listing budget' });
          return openAiCompatible(
            endpoint,
            credential,
            { ...options, totalMs: left },
            listPath(connection),
            local,
          );
        }
        return openAiCompatible(endpoint, credential, options, listPath(connection), local);
    }
  }

  return { list };
}

export type ListingService = ReturnType<typeof createListing>;
