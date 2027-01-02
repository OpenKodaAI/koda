/**
 * The one brand table (L04 §5.1, §5.3, §5.5, §5.7, §7; M2 breakdown §2.1). Zod-free: the Core and
 * the renderer both read it as a value (`@koda/contracts/providers/brands`), so a base URL, a
 * models.dev mapping or an auth header is written once. Vendor facts marked `m2-verify` are
 * checked against the live APIs before M2 closes (L28 §1, `docs/testing/verify-log.md`).
 */

/** The vendors' programs, from the same Zod-free entry point as the brands that they belong to. */
export {
  AGENT_CLI_KINDS,
  AGENT_CLIS,
  agentCli,
  agentCliOf,
  isAgentCli,
  type AgentCliKind,
} from './agent-clis';

/** Every `ProviderBrand` of the desktop build (L04 §9.1 item 1). The test brand `fake` is not here. */
export const PROVIDER_BRANDS = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'openrouter',
  'mistral',
  'deepseek',
  'ollama',
  'copilot',
  'kimi',
  'minimax',
  'qwen',
  'opencode',
  'custom',
  'acp',
] as const;
export type ProviderBrandName = (typeof PROVIDER_BRANDS)[number];

/** The deterministic fake brand (L04 §2.1, L28 §5.2): accepted only by test builds (`KODA_TEST_HOOKS`). */
export const TEST_PROVIDER_BRAND = 'fake';

/** Kinds of credential a brand accepts (L04 §2.2). `none` = a custom endpoint without a key. */
export type BrandCredentialKind = 'api-key' | 'cli' | 'local' | 'none';

/** How the key travels (L04 §5.1, §7). Keys never go in URLs (Google uses the header form). */
export type BrandAuthStyle = 'bearer' | 'x-api-key' | 'x-goog-api-key' | 'none';

export interface BrandInfo {
  brand: ProviderBrandName;
  /** Display name of the seeded connection row (L04 §2.1 `name`). */
  name: string;
  /** L04 §2.1 `base_url` when null; `null` = no default (custom, CLI-only and ACP brands). */
  defaultBaseUrl: string | null;
  /** models.dev provider id (L04 §5.3 brand map); `null` = no catalogue entry. */
  catalogueProvider: string | null;
  credentialKinds: readonly BrandCredentialKind[];
  /** Path appended to the base URL to list models (L04 §5.1, §5.5); `null` = none. `m2-verify`. */
  listModelsPath: string | null;
  /**
   * Path of the connection-test probe when it differs from the list path (L04 §5.5): OpenRouter's
   * model list is public, so its key is tested on `/key` (M2 breakdown §6 item 15). `m2-verify`.
   */
  probePath: string | null;
  auth: BrandAuthStyle;
  /** Fixed headers sent with every request (Anthropic's API version). `m2-verify`. */
  extraHeaders: Readonly<Record<string, string>>;
  /** L04 §5.1 `supportsSubscription(brand)`: a `cli` credential is possible (from M6). */
  supportsSubscription: boolean;
  /** Prefixes a pasted key usually starts with; a hint for the form, never a validation rule. */
  keyHintPrefixes: readonly string[];
  /** Seeded as a `removable = 0` row at boot (L04 §2.1). See `SEEDED_BRANDS`. */
  seeded: boolean;
}

const ANTHROPIC_VERSION = '2023-06-01';

export const BRANDS: Readonly<Record<ProviderBrandName, BrandInfo>> = {
  anthropic: {
    brand: 'anthropic',
    name: 'Anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    catalogueProvider: 'anthropic',
    credentialKinds: ['api-key', 'cli'],
    listModelsPath: '/v1/models',
    probePath: null,
    auth: 'x-api-key',
    extraHeaders: { 'anthropic-version': ANTHROPIC_VERSION },
    supportsSubscription: true,
    keyHintPrefixes: ['sk-ant-'],
    seeded: true,
  },
  openai: {
    brand: 'openai',
    name: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    catalogueProvider: 'openai',
    credentialKinds: ['api-key', 'cli'],
    listModelsPath: '/models',
    probePath: null,
    auth: 'bearer',
    extraHeaders: {},
    supportsSubscription: true,
    keyHintPrefixes: ['sk-'],
    seeded: true,
  },
  google: {
    brand: 'google',
    name: 'Google',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    catalogueProvider: 'google',
    // The plan works only through Google's own Antigravity CLI, never the Gemini CLI (ADR 0003, 0215).
    credentialKinds: ['api-key', 'cli'],
    listModelsPath: '/v1beta/models',
    probePath: null,
    auth: 'x-goog-api-key',
    extraHeaders: {},
    supportsSubscription: true,
    keyHintPrefixes: ['AIza'],
    seeded: true,
  },
  xai: {
    brand: 'xai',
    name: 'xAI',
    defaultBaseUrl: 'https://api.x.ai/v1',
    catalogueProvider: 'xai',
    credentialKinds: ['api-key', 'cli'],
    listModelsPath: '/models',
    probePath: null,
    auth: 'bearer',
    extraHeaders: {},
    supportsSubscription: true,
    keyHintPrefixes: ['xai-'],
    seeded: true,
  },
  openrouter: {
    brand: 'openrouter',
    name: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    catalogueProvider: 'openrouter',
    credentialKinds: ['api-key'],
    listModelsPath: '/models',
    probePath: '/key',
    auth: 'bearer',
    extraHeaders: {},
    supportsSubscription: false,
    keyHintPrefixes: ['sk-or-'],
    seeded: true,
  },
  mistral: {
    brand: 'mistral',
    name: 'Mistral',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    catalogueProvider: 'mistral',
    credentialKinds: ['api-key', 'cli'],
    listModelsPath: '/models',
    probePath: null,
    auth: 'bearer',
    extraHeaders: {},
    supportsSubscription: true,
    keyHintPrefixes: [],
    seeded: true,
  },
  deepseek: {
    brand: 'deepseek',
    name: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com',
    catalogueProvider: 'deepseek',
    credentialKinds: ['api-key'],
    listModelsPath: '/models',
    probePath: null,
    auth: 'bearer',
    extraHeaders: {},
    supportsSubscription: false,
    keyHintPrefixes: ['sk-'],
    seeded: true,
  },
  ollama: {
    brand: 'ollama',
    name: 'Ollama',
    // Loopback literal, never `localhost` (M2 breakdown §4.1 rule 6).
    defaultBaseUrl: 'http://127.0.0.1:11434',
    catalogueProvider: 'ollama',
    credentialKinds: ['local'],
    listModelsPath: '/api/tags',
    probePath: '/api/version',
    auth: 'none',
    extraHeaders: {},
    supportsSubscription: false,
    keyHintPrefixes: [],
    seeded: true,
  },
  copilot: {
    brand: 'copilot',
    name: 'GitHub Copilot',
    defaultBaseUrl: null,
    catalogueProvider: 'github-copilot',
    credentialKinds: ['cli'],
    listModelsPath: null,
    probePath: null,
    auth: 'none',
    extraHeaders: {},
    supportsSubscription: true,
    keyHintPrefixes: [],
    seeded: true,
  },
  // The plan also has a key for other programs, which the vendor allows in writing (ADR 0215).
  kimi: {
    brand: 'kimi',
    name: 'Kimi',
    defaultBaseUrl: 'https://api.kimi.ai/coding/v1',
    catalogueProvider: 'kimi-code-plan-global',
    credentialKinds: ['api-key', 'cli'],
    listModelsPath: '/models',
    probePath: null,
    auth: 'bearer',
    extraHeaders: {},
    supportsSubscription: true,
    keyHintPrefixes: [],
    seeded: true,
  },
  minimax: {
    brand: 'minimax',
    name: 'MiniMax',
    defaultBaseUrl: 'https://api.minimax.io/v1',
    catalogueProvider: 'minimax-coding-plan',
    credentialKinds: ['api-key', 'cli'],
    listModelsPath: '/models',
    probePath: null,
    auth: 'bearer',
    extraHeaders: {},
    supportsSubscription: true,
    keyHintPrefixes: ['sk-cp-'],
    seeded: true,
  },
  qwen: {
    brand: 'qwen',
    name: 'Qwen',
    defaultBaseUrl: null,
    catalogueProvider: null,
    credentialKinds: ['cli'],
    listModelsPath: null,
    probePath: null,
    auth: 'none',
    extraHeaders: {},
    supportsSubscription: true,
    keyHintPrefixes: [],
    seeded: true,
  },
  opencode: {
    brand: 'opencode',
    name: 'OpenCode',
    defaultBaseUrl: null,
    catalogueProvider: null,
    credentialKinds: ['cli'],
    listModelsPath: null,
    probePath: null,
    auth: 'none',
    extraHeaders: {},
    supportsSubscription: true,
    keyHintPrefixes: [],
    seeded: true,
  },
  custom: {
    brand: 'custom',
    name: 'Custom endpoint',
    defaultBaseUrl: null,
    catalogueProvider: null,
    credentialKinds: ['api-key', 'none', 'local'],
    listModelsPath: '/models',
    probePath: null,
    auth: 'bearer',
    extraHeaders: {},
    supportsSubscription: false,
    keyHintPrefixes: [],
    seeded: false,
  },
  acp: {
    brand: 'acp',
    name: 'ACP agent',
    defaultBaseUrl: null,
    catalogueProvider: null,
    credentialKinds: ['cli'],
    listModelsPath: null,
    probePath: null,
    auth: 'none',
    extraHeaders: {},
    /** An own ACP agent is its own runtime, not a vendor subscription (L04 §5.1). */
    supportsSubscription: false,
    keyHintPrefixes: [],
    seeded: false,
  },
};

/** Brands seeded as built-in rows at boot, in list order (L04 §2.1; idempotent insert of missing rows). */
export const SEEDED_BRANDS: readonly ProviderBrandName[] = PROVIDER_BRANDS.filter(
  (brand) => BRANDS[brand].seeded,
);

export function catalogApiBrand(brand: ProviderBrandName): boolean {
  const info = BRANDS[brand];
  return info.seeded && info.credentialKinds.includes('api-key');
}

export function brandInfo(brand: ProviderBrandName): BrandInfo {
  return BRANDS[brand];
}

/** L04 §5.1: brands where a `cli` credential exists (shown only with the runtime flag on, L05 §5.10). */
export function supportsSubscription(brand: ProviderBrandName): boolean {
  return BRANDS[brand].supportsSubscription;
}

/** The LM Studio preset of a `custom`/`local` connection (L04 §5.1, §5.7). */
export const LM_STUDIO_PRESET = {
  defaultBaseUrl: 'http://127.0.0.1:1234',
  listModelsPath: '/api/v0/models',
  fallbackListModelsPath: '/v1/models',
} as const;

/**
 * Local discovery targets (L04 §5.7; breakdown §4.1 rule 6): loopback literals only, never a host
 * name, never a LAN scan. Probed with an 800 ms timeout.
 */
export const LOCAL_DISCOVERY_TARGETS = [
  { server: 'ollama', baseUrl: 'http://127.0.0.1:11434', probePath: '/api/version' },
  { server: 'ollama', baseUrl: 'http://[::1]:11434', probePath: '/api/version' },
  { server: 'lmstudio', baseUrl: 'http://127.0.0.1:1234', probePath: '/api/v0/models' },
  { server: 'lmstudio', baseUrl: 'http://[::1]:1234', probePath: '/api/v0/models' },
] as const;

/** The catalogue source (L04 §5.3; L03 §5.11 consumer row `catalogue`). */
export const CATALOGUE_URL = 'https://models.dev/api.json';

/**
 * Compiled egress allow-list (breakdown §4.1 rule 4): each brand's API host and `models.dev`.
 * provider-net adds the hosts of user-configured base URLs and the loopback discovery targets;
 * any other host is refused before DNS.
 */
export const COMPILED_EGRESS_HOSTS: readonly string[] = [
  ...new Set(
    [...PROVIDER_BRANDS.map((brand) => BRANDS[brand].defaultBaseUrl), CATALOGUE_URL].flatMap(
      (url) => {
        if (url === null) return [];
        const host = new URL(url).hostname;
        return host === '127.0.0.1' ? [] : [host];
      },
    ),
  ),
];
