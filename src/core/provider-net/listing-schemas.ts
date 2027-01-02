import * as z from 'zod';

/**
 * Zod schemas of every vendor listing provider-net reads (M2 breakdown §4.1 rule 7: listings are
 * untrusted; strings and numbers bounded). Unknown fields are ignored (`z.object`, not strict):
 * vendors add fields. Shapes are `m2-verify` items 4, 6 and 7 (`docs/testing/verify-log.md`).
 */

const Slug = z.string().min(1).max(200);
const Name = z.string().max(200);
const Tokens = z.number().int().min(0).max(100_000_000);
const MAX_ITEMS = 5_000;

/** OpenAI, xAI, Mistral, DeepSeek, custom endpoints, LM Studio `/v1/models`. */
export const OpenAiListSchema = z.object({
  data: z
    .array(
      z.object({
        id: Slug,
        // Mistral adds these; others omit them.
        max_context_length: Tokens.optional(),
        capabilities: z
          .object({
            function_calling: z.boolean().optional(),
            vision: z.boolean().optional(),
          })
          .optional(),
      }),
    )
    .max(MAX_ITEMS),
});

const Support = z.object({ supported: z.boolean() });
/** A level the vendor leaves out or answers `null` for is not stated as supported. */
const Level = Support.nullish().catch(undefined);

/** Anthropic `GET /v1/models` (paged with `after_id`). Each capability is read on its own. */
export const AnthropicListSchema = z.object({
  data: z
    .array(
      z.object({
        id: Slug,
        display_name: Name.optional(),
        max_input_tokens: Tokens.nullish().catch(undefined),
        max_tokens: Tokens.nullish().catch(undefined),
        capabilities: z
          .object({
            server_tools: z.object({ web_search: Support }).optional().catch(undefined),
            effort: Support.extend({
              low: Level,
              medium: Level,
              high: Level,
              xhigh: Level,
              max: Level,
            })
              .optional()
              .catch(undefined),
          })
          .optional()
          .catch(undefined),
      }),
    )
    .max(MAX_ITEMS),
  has_more: z.boolean().optional(),
  last_id: z.string().max(200).nullable().optional(),
});

/** Google `GET /v1beta/models` (paged with `pageToken`). */
export const GoogleListSchema = z.object({
  models: z
    .array(
      z.object({
        name: z.string().min(1).max(256),
        displayName: Name.optional(),
        inputTokenLimit: Tokens.optional(),
        outputTokenLimit: Tokens.optional(),
        supportedGenerationMethods: z.array(z.string().max(64)).max(32).optional(),
      }),
    )
    .max(MAX_ITEMS)
    .optional(),
  nextPageToken: z.string().max(1_000).optional(),
});

/** OpenRouter `GET /api/v1/models` (public). */
export const OpenRouterListSchema = z.object({
  data: z
    .array(
      z.object({
        id: Slug,
        name: Name.optional(),
        context_length: Tokens.nullable().optional(),
        supported_parameters: z.array(z.string().max(64)).max(64).optional(),
      }),
    )
    .max(MAX_ITEMS),
});

/** OpenRouter `GET /api/v1/key`. */
export const OpenRouterKeySchema = z.object({
  data: z.object({
    limit: z.number().min(0).max(1e9).nullable().optional(),
    usage: z.number().min(0).max(1e9),
    limit_reset: z.string().max(32).nullable().optional(),
  }),
});

/** Ollama `GET /api/version`. */
export const OllamaVersionSchema = z.object({ version: z.string().max(64) });

/** Ollama `GET /api/tags`. */
export const OllamaTagsSchema = z.object({
  models: z.array(z.object({ name: Slug, model: Slug.optional() })).max(MAX_ITEMS),
});

/** Ollama `POST /api/show`. */
export const OllamaShowSchema = z.object({
  capabilities: z.array(z.string().max(64)).max(32).optional(),
  model_info: z.record(z.string().max(200), z.unknown()).optional(),
});

/** LM Studio `GET /api/v0/models`. */
export const LmStudioListSchema = z.object({
  data: z
    .array(
      z.object({
        id: Slug,
        type: z.string().max(32).optional(),
        state: z.string().max(32).optional(),
        max_context_length: Tokens.optional(),
      }),
    )
    .max(MAX_ITEMS),
});

/** One line of Ollama's `POST /api/pull` NDJSON stream. */
export const OllamaPullLineSchema = z.object({
  status: z.string().max(200).optional(),
  total: z.number().int().min(0).max(1e15).optional(),
  completed: z.number().int().min(0).max(1e15).optional(),
  error: z.string().max(2_000).optional(),
});
