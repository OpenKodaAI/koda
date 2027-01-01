import type { ModelProfile } from '@koda/contracts/entities/model';
import type { ListedModel } from './ports';

/**
 * Profiles of models the catalogue does not know (L04 §5.4 step 2, §5.7). Capability fields take
 * their "absent" value (§2.6); nothing is guessed beyond what the listing states.
 */

const DEFAULT_CONTEXT = 8_192;
const DEFAULT_MAX_OUTPUT = 4_096;

function base(listed: ListedModel): ModelProfile {
  return {
    slug: listed.slug,
    name: listed.name?.trim() ? listed.name.trim().slice(0, 200) : listed.slug.slice(0, 200),
    family: 'unknown',
    kind: 'chat',
    tier: 'balanced',
    input: ['text'],
    output: ['text'],
    tools: listed.tools === true,
    structuredOutput: false,
    code: false,
    contextWindow: listed.contextWindow ?? DEFAULT_CONTEXT,
    maxOutput: listed.maxOutput ?? DEFAULT_MAX_OUTPUT,
    promptCaching: 'none',
    cacheTtls: [],
    nativeCompaction: null,
    contextEditing: false,
    nativeToolSearch: false,
    tokenCountEndpoint: false,
    webSearch: false,
    computerUse: null,
    efforts: [],
    defaultEffort: null,
    effortMap: {},
    runtime: 'native',
    deprecated: false,
    openWeights: false,
  };
}

/**
 * §5.4 step 2 `inferred`: text in and out, `tools` only if the listing says so, context from the
 * listing or 8,192, max output 4,096, no effort control, price unknown, tier `balanced` (§5.4
 * "unknown price → balanced").
 */
export function inferredProfile(listed: ListedModel): ModelProfile {
  return base(listed);
}

/**
 * §5.7 `local-server`: what Ollama (`/api/show` capabilities, context length) or LM Studio
 * (`max_context_length`, `type: vlm`) reported; tier `local`, open weights. A `thinking` model has
 * the Ollama levels `none`, `high` (§5.6; gpt-oss's own list comes from the overrides file).
 */
export function localServerProfile(listed: ListedModel): ModelProfile {
  const profile = base(listed);
  return {
    ...profile,
    family: 'local',
    tier: 'local',
    kind: listed.embedding === true ? 'embedding' : 'chat',
    input: listed.vision === true ? ['text', 'image'] : ['text'],
    efforts: listed.thinking === true ? ['none', 'high'] : [],
    defaultEffort: listed.thinking === true ? 'high' : null,
    openWeights: true,
  };
}
