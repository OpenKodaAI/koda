import type { ModelRuntime } from '../entities/model';
import type { ReasoningEffort } from './agent';
import type { ID, ISODate } from './common';

export type ProviderBrand =
  | 'anthropic'
  | 'openai'
  | 'google'
  | 'xai'
  | 'openrouter'
  | 'ollama'
  | 'mistral'
  | 'deepseek'
  /** GitHub Copilot through its CLI SDK (L04 §5.1; `cli` only, from M6). */
  | 'copilot'
  /** Vendors with a plan for coding: a program of their own, and for two also a plan key. */
  | 'kimi'
  | 'minimax'
  | 'qwen'
  | 'opencode'
  /** A hand-added endpoint (OpenAI-compatible API or a local server such as LM Studio). */
  | 'custom'
  /** A custom ACP agent connection (L04 §9.1 item 1; from M6). */
  | 'acp';

/** L04 §2.6 / §9.1: the kinds a model serves; pickers list `chat` only. */
export type ModelKind = 'chat' | 'embedding' | 'transcription' | 'speech';
/** L04 §2.3 `profile_source`. */
export type ModelProfileSource = 'catalogue' | 'runtime' | 'local-server' | 'inferred' | 'override';

/** L04 §9.1 item 5: `used` and `resetsInSeconds` are null when unknown (never shown as 0%). */
export interface UsageWindow {
  id: ID;
  /** "5h", "Weekly", "Opus weekly"… */
  label: string;
  /** 0–1; null = unknown. */
  used: number | null;
  /** null = unknown. */
  resetsInSeconds: number | null;
  /** When the source last reported. */
  observedAt?: ISODate;
  /** No report for 15 min from a `cli-event` source (L04 §4.3); shown with its age. */
  stale: boolean;
}

export interface Model {
  id: ID;
  providerId: ID;
  name: string;
  /** API identifier, rendered in mono. */
  slug: string;
  contextWindow: number;
  /** USD per MTok; 0 for local models, null when unknown ("Price unknown"). */
  inputPricePerMTok: number | null;
  outputPricePerMTok: number | null;
  capabilities: ('vision' | 'tools' | 'reasoning' | 'audio' | 'code' | 'fast')[];
  enabled: boolean;
  tier: 'flagship' | 'balanced' | 'fast' | 'local';
  /** One or two sentences on what the model is good at. */
  description?: string;
  /** The model's effort levels, ascending; [] = no reasoning control (L04 §5.6). */
  efforts: ReasoningEffort[];
  /** false = the last sync did not list it (kept so references still render). */
  available: boolean;
  profileSource: ModelProfileSource;
  runtime?: ModelRuntime | undefined;
  kind: ModelKind;
  /** The catalogue or an override marks it deprecated (L04 §2.6); shown as a badge. */
  deprecated?: boolean;
}

/** L04 §9.1 item 4: the plan a subscription credential is on. */
export interface ProviderPlan {
  name: string;
  /** What the user said they pay; null = unknown (never a guessed price). */
  monthlyUsd: number | null;
  nameSource: 'runtime' | 'user';
}

/** L04 §9.1 item 4: one credential of a connection. */
export interface ProviderCredential {
  id: ID;
  connectionId: ID;
  kind: 'api-key' | 'cli' | 'local' | 'none';
  /** "Work key", "System login". */
  label: string;
  /** Masked key, e.g. "sk-ant-…4f2a". */
  masked?: string;
  status: 'untested' | 'ok' | 'error' | 'signed-out';
  /** Error code of the last failure (also `vault.locked` / `secret.not_found`, derived). */
  lastError?: string;
  lastTestedAt?: ISODate;
  latencyMs?: number;
  isDefault: boolean;
  /** "Use when at limit" (L04 §5.2). */
  rotateOnLimit: boolean;
  plan?: ProviderPlan;
}

export interface Provider {
  id: ID;
  brand: ProviderBrand;
  name: string;
  description: string;
  status: 'connected' | 'disconnected' | 'error';
  auth: 'api-key' | 'subscription' | 'local';
  /** The default credential's masked key, e.g. "sk-ant-…4f2a". */
  maskedKey?: string;
  baseUrl?: string;
  plan?: ProviderPlan;
  usage: UsageWindow[];
  models: Model[];
  credentials: ProviderCredential[];
  usageState: 'reported' | 'unknown' | 'stale' | 'not-applicable';
  /** false hides the connection from pickers without deleting it. */
  enabled: boolean;
  /** false for the built-in brand rows (L04 §2.1). */
  removable: boolean;
  maxInFlight: number;
  maxConcurrentRuns: number;
}

/** Which model each kind of work uses by default (L04 §5.8). null = not set yet. */
export interface ModelDefaults {
  chat: ID | null;
  coding: ID | null;
  fast: ID | null;
  title: ID | null;
  fallback: { modelId: ID | null; enabled: boolean; allowCrossing: boolean };
  effort: ReasoningEffort;
}

export type IntegrationCategory =
  'code' | 'communication' | 'productivity' | 'data' | 'design' | 'project' | 'mcp';

export interface IntegrationScope {
  id: ID;
  label: string;
  description: string;
  granted: boolean;
  /** Lets agents change or send things on the user's behalf. */
  risky?: boolean;
}

/** One tool call an agent made through an integration. */
export interface IntegrationActivity {
  id: ID;
  agentId: ID;
  /** Tool or action, e.g. "Opened pull request #412". */
  action: string;
  at: ISODate;
  result: 'success' | 'failure' | 'pending';
}

/** One signed-in account of an integration (a GitHub user or org, a Slack workspace, a mailbox). */
export interface IntegrationAccount {
  id: ID;
  /** Person, workspace or organisation, e.g. "Acme" or "Maya Costa". */
  name: string;
  /** Handle, email or domain shown under the name, e.g. "maya@acme.dev", "acme.slack.com". */
  handle: string;
  /** Picture; initials of `name` when missing. */
  avatarUrl?: string;
  /** `expired`: the token needs a new sign-in. `error`: the service rejected the account. */
  status: 'connected' | 'expired' | 'error';
  connectedAt: ISODate;
  /** Agents allowed to act through this account. */
  agentIds: ID[];
  /** Used when an agent doesn't pick an account. Exactly one per connected integration. */
  isDefault: boolean;
}

export interface Integration {
  id: ID;
  name: string;
  /** Key used by BrandIcon. */
  brand: string;
  category: IntegrationCategory;
  description: string;
  /** Every signed-in account, default first. Empty when not connected. */
  accounts: IntegrationAccount[];
  /**
   * Summary of `accounts`: `available` with none, `needs-attention` when any account is expired
   * or failing, else `connected`.
   */
  status: 'connected' | 'available' | 'needs-attention';
  /** Summary: the default account as "name · handle". */
  account?: string;
  scopes: IntegrationScope[];
  /** Summary: agents that may use any of the accounts. */
  agentIds: ID[];
  /** Summary: when the first account was connected. */
  connectedAt?: ISODate;
  /** Suggested in "Recommended for you" while not connected. */
  recommended?: boolean;
  /** How the user connects it. Default `oauth`. */
  auth?: 'oauth' | 'api-key';
  /** Most recent tool calls, newest first. */
  activity?: IntegrationActivity[];
}

export interface McpServer {
  id: ID;
  name: string;
  transport: 'stdio' | 'http';
  /** Command or URL. */
  endpoint: string;
  status: 'running' | 'stopped' | 'error';
  toolCount: number;
  error?: string;
  /** Names of the tools the server exposes. */
  tools?: string[];
  env?: { key: string; value: string }[];
}

/**
 * A `settings.shortcuts` item as the UI holds it (L26 §5.4, §9 R18; schema `rpc/settings.ts`).
 * The catalogue fields are optional until `ShortcutsSection` reads `settings.shortcuts` (L30 §5.3:
 * the mock data has none of them); `label` stays for the mock adapter until then.
 */
export interface Shortcut {
  id: ID;
  group: 'general' | 'navigation' | 'chat' | 'code' | 'global';
  /** `shortcutLabels.<id>` in the settings namespace. */
  labelKey?: string;
  /** The catalogue default per platform (`shortcuts.ts`). */
  defaultKeys?: { mac: string[]; other: string[] };
  /** Where the binding fires. */
  context?: 'any' | 'chat' | 'code' | 'composer';
  /** `global` = registered with the OS by main (works when Koda is in the background). */
  scope?: 'app' | 'global';
  /** Effective keys in mac notation; rendered per platform by <Kbd>. e.g. ["mod", "K"]. */
  keys: string[];
  /** @deprecated UI-phase English fallback; use `labelKey`. Removed when the mock is. */
  label: string;
}

export type ThemePreference = 'dark' | 'light' | 'system';
export type Density = 'comfortable' | 'compact';
export type Locale = 'en' | 'pt-BR';

export interface Preferences {
  theme: ThemePreference;
  density: Density;
  locale: Locale;
  reduceMotion: boolean;
  animateMascots: boolean;
  usageDisplay: 'used' | 'remaining';
  statusBarDetail: 'compact' | 'detailed';
  sendWith: 'enter' | 'mod-enter';
  notifications: {
    needsYou: boolean;
    finished: boolean;
    failed: boolean;
    mentions: boolean;
    sounds: boolean;
  };
  telemetry: boolean;
}
