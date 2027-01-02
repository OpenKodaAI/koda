import type {
  Model,
  ModelDefaults,
  Provider,
  ProviderCredential,
  ReasoningEffort,
  UsageWindow,
} from '@/domain';
import { HOUR, DAY } from './time';

/** The levels of L04 §5.6: Claude as Claude Code lists it, GPT as its API takes it. */
const CLAUDE: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const GPT: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const GEMINI_3: ReasoningEffort[] = ['low', 'high'];
const XAI: ReasoningEffort[] = ['low', 'high'];
const DEEPSEEK: ReasoningEffort[] = ['none', 'high'];
const MISTRAL: ReasoningEffort[] = ['low', 'medium', 'high'];
const KIMI: ReasoningEffort[] = ['low', 'high', 'max'];
const MINIMAX: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Effort levels of the reasoning models in this fixture; others have no control (`[]`). */
const efforts: Record<string, ReasoningEffort[]> = {
  'claude-opus-5-5': CLAUDE,
  'claude-sonnet-5-5': CLAUDE,
  'claude-haiku-5-5': CLAUDE,
  'gpt-6-astra': GPT,
  'grok-4.7': XAI,
  'gemini-3.5-pro': GEMINI_3,
  // OpenRouter: the routed model's list.
  'deepseek/deepseek-v4': DEEPSEEK,
  'mistral-large-3': MISTRAL,
  'deepseek-v4': DEEPSEEK,
  'k3.1-pro': KIMI,
  'k3.2-flash': KIMI,
  'MiniMax-M4': MINIMAX,
  'MiniMax-M3.1-Flash': MINIMAX,
};

const descriptions: Record<string, string> = {
  'claude-opus-5-5':
    'The most capable Claude model. Best for long agentic coding sessions and hard reasoning.',
  'claude-sonnet-5-5': 'Strong all-rounder with a great balance of speed, quality and cost.',
  'claude-haiku-5-5': 'Fast and cheap. Good for titles, summaries, routing and quick edits.',
  'gpt-6-astra': 'OpenAI flagship with native audio, strong at code review and analysis.',
  'gpt-6-mini': 'Small, fast GPT model for background chores and classification.',
  'grok-4.7': 'Grok flagship with real-time web knowledge. Good for research.',
  'grok-4.7-fast': 'Low-latency Grok for short tool-calling loops.',
  'gemini-3.5-pro': 'Huge 2M context and multimodal input: whole repos, long PDFs, video.',
  'gemini-3.5-flash': 'Fast multimodal model with a 1M context window.',
  'deepseek/deepseek-v4': 'Open-weights reasoning model served through OpenRouter.',
  'meta-llama/llama-4-maverick': 'Open multimodal model with a 1M context, via OpenRouter.',
  'qwen3-coder:32b': 'Local coding model. Runs on your machine; nothing leaves it.',
  'llama4:8b': 'Small local model for quick drafts and offline work.',
  'mistral-large-3': 'Mistral flagship with strong multilingual output.',
  'codestral-3': 'Mistral model tuned for code completion and edits.',
  'deepseek-v4': 'DeepSeek reasoning model, very low price per token.',
  'deepseek-v4-chat': 'DeepSeek chat model for everyday tasks.',
  'k3.1-pro': 'Kimi flagship for long coding sessions with a 1M context.',
  'k3.2-flash': 'Fast Kimi model for quick edits and small tasks.',
  'MiniMax-M4': 'MiniMax flagship for coding agents with a 1M context.',
  'MiniMax-M3.1-Flash': 'Fast MiniMax model for everyday coding.',
};

const m = (
  providerId: string,
  id: string,
  name: string,
  tier: Model['tier'],
  contextWindow: number,
  inputPricePerMTok: number | null,
  outputPricePerMTok: number | null,
  capabilities: Model['capabilities'],
  enabled = true,
): Model => ({
  id,
  providerId,
  name,
  slug: id,
  tier,
  contextWindow,
  inputPricePerMTok,
  outputPricePerMTok,
  capabilities,
  enabled,
  description: descriptions[id],
  efforts: capabilities.includes('reasoning') ? (efforts[id] ?? []) : [],
  available: true,
  profileSource: tier === 'local' ? 'local-server' : 'catalogue',
  kind: 'chat',
});

/** UI-phase provider fixture; `provider()` fills the L04 §9.1 fields (R-a replaces this seed). */
type ProviderSeed = Omit<
  Provider,
  | 'plan'
  | 'usage'
  | 'credentials'
  | 'usageState'
  | 'enabled'
  | 'removable'
  | 'maxInFlight'
  | 'maxConcurrentRuns'
> & { plan?: string; usage: Omit<UsageWindow, 'stale'>[] };

function credentials(seed: ProviderSeed): ProviderCredential[] {
  if (seed.status === 'disconnected') return [];
  const kind = seed.auth === 'subscription' ? 'cli' : seed.auth === 'local' ? 'local' : 'api-key';
  return [
    {
      id: `${seed.id}-default`,
      connectionId: seed.id,
      kind,
      label: kind === 'cli' ? 'System login' : kind === 'local' ? 'Local server' : 'API key',
      ...(seed.maskedKey ? { masked: seed.maskedKey } : {}),
      status: seed.status === 'error' ? 'error' : 'ok',
      isDefault: true,
      rotateOnLimit: false,
      ...(seed.plan ? { plan: { name: seed.plan, monthlyUsd: null, nameSource: 'user' } } : {}),
    },
  ];
}

const provider = ({ plan, usage, ...seed }: ProviderSeed): Provider => ({
  ...seed,
  ...(plan ? { plan: { name: plan, monthlyUsd: null, nameSource: 'user' } } : {}),
  usage: usage.map((window) => ({ ...window, stale: false })),
  credentials: credentials({ ...seed, usage, ...(plan ? { plan } : {}) }),
  usageState:
    usage.length > 0 ? 'reported' : seed.auth === 'subscription' ? 'unknown' : 'not-applicable',
  enabled: true,
  removable: seed.brand === 'custom',
  maxInFlight: 4,
  maxConcurrentRuns: seed.auth === 'subscription' ? 2 : 4,
});

const seeds: ProviderSeed[] = [
  {
    id: 'anthropic',
    brand: 'anthropic',
    name: 'Anthropic',
    description: 'Claude models for reasoning, coding and long-running agents.',
    status: 'connected',
    auth: 'subscription',
    plan: 'Max 20x',
    usage: [
      { id: '5h', label: '5h', used: 0.42, resetsInSeconds: 2 * HOUR * 60 + 48 * 60 },
      { id: 'week', label: 'Weekly', used: 0.59, resetsInSeconds: (4 * DAY + 6 * HOUR) * 60 },
      {
        id: 'opus-week',
        label: 'Opus weekly',
        used: 0.83,
        resetsInSeconds: (4 * DAY + 6 * HOUR) * 60,
      },
    ],
    models: [
      m('anthropic', 'claude-opus-5-5', 'Claude Opus 5.5', 'flagship', 1_000_000, 5, 25, [
        'vision',
        'tools',
        'reasoning',
        'code',
      ]),
      m('anthropic', 'claude-sonnet-5-5', 'Claude Sonnet 5.5', 'balanced', 1_000_000, 3, 15, [
        'vision',
        'tools',
        'reasoning',
        'code',
      ]),
      m('anthropic', 'claude-haiku-5-5', 'Claude Haiku 5.5', 'fast', 200_000, 1, 5, [
        'vision',
        'tools',
        'reasoning',
        'fast',
      ]),
    ],
  },
  {
    id: 'openai',
    brand: 'openai',
    name: 'OpenAI',
    description: 'GPT models and Codex for coding agents.',
    status: 'connected',
    auth: 'api-key',
    maskedKey: 'sk-proj-…9c1e',
    // API keys report no usage windows (L04 §5.11, §9 item 10).
    usage: [],
    models: [
      m('openai', 'gpt-6-astra', 'GPT-6 Astra', 'flagship', 400_000, 4, 20, [
        'vision',
        'tools',
        'reasoning',
        'code',
        'audio',
      ]),
      m('openai', 'gpt-6-mini', 'GPT-6 mini', 'fast', 400_000, 0.4, 1.6, [
        'vision',
        'tools',
        'fast',
      ]),
    ],
  },
  {
    id: 'xai',
    brand: 'xai',
    name: 'xAI',
    description: 'Grok models with real-time knowledge.',
    status: 'connected',
    auth: 'api-key',
    maskedKey: 'xai-…77ab',
    usage: [],
    models: [
      m('xai', 'grok-4.7', 'Grok 4.7', 'flagship', 256_000, 3, 15, [
        'vision',
        'tools',
        'reasoning',
        'code',
      ]),
      m(
        'xai',
        'grok-4.7-fast',
        'Grok 4.7 Fast',
        'fast',
        256_000,
        0.3,
        1.2,
        ['tools', 'fast'],
        false,
      ),
    ],
  },
  {
    id: 'google',
    brand: 'google',
    name: 'Google',
    description: 'Gemini models with large context and multimodal input.',
    status: 'disconnected',
    auth: 'api-key',
    usage: [],
    models: [
      m(
        'google',
        'gemini-3.5-pro',
        'Gemini 3.5 Pro',
        'flagship',
        2_000_000,
        2.5,
        12,
        ['vision', 'tools', 'reasoning', 'audio'],
        false,
      ),
      m(
        'google',
        'gemini-3.5-flash',
        'Gemini 3.5 Flash',
        'fast',
        1_000_000,
        0.2,
        0.8,
        ['vision', 'tools', 'fast'],
        false,
      ),
    ],
  },
  {
    id: 'openrouter',
    brand: 'openrouter',
    name: 'OpenRouter',
    description: 'One key for hundreds of models from many providers.',
    status: 'error',
    auth: 'api-key',
    maskedKey: 'sk-or-…e02d',
    usage: [],
    models: [
      m(
        'openrouter',
        'deepseek/deepseek-v4',
        'DeepSeek V4',
        'balanced',
        128_000,
        // OpenRouter routes carry no catalogue price here: "Price unknown" (L04 §9.1 item 3).
        null,
        null,
        ['tools', 'reasoning', 'code'],
        false,
      ),
      m(
        'openrouter',
        'meta-llama/llama-4-maverick',
        'Llama 4 Maverick',
        'balanced',
        1_000_000,
        null,
        null,
        ['vision', 'tools'],
        false,
      ),
    ],
  },
  {
    id: 'ollama',
    brand: 'ollama',
    name: 'Ollama',
    description: 'Run open models locally. Nothing leaves your machine.',
    status: 'connected',
    auth: 'local',
    baseUrl: 'http://127.0.0.1:11434',
    usage: [],
    models: [
      m('ollama', 'qwen3-coder:32b', 'Qwen3 Coder 32B', 'local', 128_000, 0, 0, ['tools', 'code']),
      m('ollama', 'llama4:8b', 'Llama 4 8B', 'local', 64_000, 0, 0, ['tools', 'fast'], false),
    ],
  },
  {
    id: 'mistral',
    brand: 'mistral',
    name: 'Mistral',
    description: 'European models with strong multilingual and code output.',
    status: 'disconnected',
    auth: 'api-key',
    usage: [],
    models: [
      m(
        'mistral',
        'mistral-large-3',
        'Mistral Large 3',
        'flagship',
        256_000,
        2,
        6,
        ['tools', 'reasoning', 'code'],
        false,
      ),
      m(
        'mistral',
        'codestral-3',
        'Codestral 3',
        'fast',
        256_000,
        0.3,
        0.9,
        ['code', 'fast'],
        false,
      ),
    ],
  },
  {
    id: 'kimi',
    brand: 'kimi',
    name: 'Kimi',
    description: 'Kimi models for long coding sessions, with the Kimi Code plan.',
    status: 'disconnected',
    auth: 'api-key',
    usage: [],
    models: [
      // The plan is paid by the month, so its models have no price of their own (R5915).
      m(
        'kimi',
        'k3.1-pro',
        'Kimi K3.1 Pro',
        'flagship',
        1_048_576,
        null,
        null,
        ['vision', 'tools', 'reasoning', 'code'],
        false,
      ),
      m(
        'kimi',
        'k3.2-flash',
        'Kimi K3.2 Flash',
        'fast',
        1_048_576,
        null,
        null,
        ['vision', 'tools', 'reasoning', 'fast'],
        false,
      ),
    ],
  },
  {
    id: 'minimax',
    brand: 'minimax',
    name: 'MiniMax',
    description: 'MiniMax models for coding, with the plan of MiniMax.',
    status: 'disconnected',
    auth: 'api-key',
    usage: [],
    models: [
      m(
        'minimax',
        'MiniMax-M4',
        'MiniMax-M4',
        'flagship',
        1_000_000,
        null,
        null,
        ['vision', 'tools', 'reasoning', 'code'],
        false,
      ),
      m(
        'minimax',
        'MiniMax-M3.1-Flash',
        'MiniMax-M3.1-Flash',
        'fast',
        1_000_000,
        null,
        null,
        ['vision', 'tools', 'reasoning', 'fast'],
        false,
      ),
    ],
  },
  {
    id: 'deepseek',
    brand: 'deepseek',
    name: 'DeepSeek',
    description: 'Reasoning models at a very low price per token.',
    status: 'disconnected',
    auth: 'api-key',
    usage: [],
    models: [
      m(
        'deepseek',
        'deepseek-v4',
        'DeepSeek V4',
        'balanced',
        128_000,
        0.28,
        1.1,
        ['tools', 'reasoning', 'code'],
        false,
      ),
      m(
        'deepseek',
        'deepseek-v4-chat',
        'DeepSeek V4 Chat',
        'fast',
        128_000,
        0.14,
        0.56,
        ['tools', 'fast'],
        false,
      ),
    ],
  },
];

export const providers: Provider[] = seeds.map(provider);

export const models: Model[] = providers.flatMap((item) => item.models);

export const modelDefaults: ModelDefaults = {
  chat: 'claude-sonnet-5-5',
  coding: 'claude-opus-5-5',
  fast: 'claude-haiku-5-5',
  title: 'gpt-6-mini',
  fallback: { modelId: null, enabled: true, allowCrossing: false },
  effort: 'medium',
};
