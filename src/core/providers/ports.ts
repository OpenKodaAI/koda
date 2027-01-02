import type { ModelProfile, ProfileSource } from '@koda/contracts/entities/model';
import type { PriceRule } from '@koda/contracts/entities/price';
import type {
  CredentialKind,
  CredentialStatus,
  ProviderBrand,
  ConnectionStatus,
} from '@koda/contracts/entities/provider';
import type { JobSnapshot } from '@koda/contracts/entities/storage';
import type { SecretOwnerKind, SecretRef } from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import type { JsonValue, WriteTx } from '../db';

/**
 * Ports of `core/providers` (L04 §2.1–§2.3, §2.7–§2.8, §4, §5.1–§5.5, §5.7, §5.11; M2 breakdown §3
 * "B."). The module needs the narrow interfaces below, each with a fake in tests and a named
 * default in `defaults.ts` until its owner lands (A catalogue, D provider-net, C model-policy);
 * it offers the RPC facade (`routes/providers.ts`), `ProviderDirectory`, credential selection,
 * `concurrency`, `limitResetAt`, the egress source of user base URLs and the import sanitizer.
 */

// ---------------------------------------------------------------------------------------------
// Needed: provider-net (package D). The only code that opens sockets or resolves a key.

/**
 * Where one request goes. `secret` is a `secret://` reference: provider-net resolves it at send
 * time (`SecretStore.resolve(ref, { targetOrigin })`) and attaches it for `baseUrl`'s origin only.
 */
export interface NetTarget {
  /** `null` for a draft (onboarding's test before the credential exists). */
  connectionId: string | null;
  /** The credential whose key is sent; `null` for a draft or a connection without one. */
  credentialId: string | null;
  brand: ProviderBrand;
  /** The effective base URL: the connection's, else the brand's default. */
  baseUrl: string;
  credentialKind: CredentialKind;
  secret: SecretRef | null;
}

/** One model as a list endpoint or a local server reports it; every field but `slug` optional. */
export interface ListedModel {
  slug: string;
  name?: string;
  contextWindow?: number;
  maxOutput?: number;
  /** The effort levels that the listing states; absent = it does not say (L04 §5.4 step 2). */
  efforts?: ModelProfile['efforts'];
  /** The listing states tool support (L04 §5.4 step 2: `tools = true` only if it says so). */
  tools?: boolean;
  /** Local servers (L04 §5.7): `vision` / `vlm`, `thinking`, `embedding`. */
  vision?: boolean;
  webSearch?: boolean;
  thinking?: boolean;
  embedding?: boolean;
}

/** OpenRouter `GET /api/v1/key` (L04 §5.11; field names `m2-verify`, parsed by provider-net). */
export interface OpenRouterKeyInfo {
  /** Credit limit in USD; `null` = the key has no limit. */
  limit: number | null;
  /** USD used in the current period. */
  usage: number;
  /** The limit's reset period; `null` = it never resets. */
  limitReset: 'daily' | 'weekly' | 'monthly' | null;
}

export interface ProbeResult {
  /** Time to response headers (L04 §5.5). */
  latencyMs: number;
  /** Models the probe listed (0 when the probe does not list, e.g. OpenRouter `/key`). */
  models: number;
  /** OpenRouter's probe answer also feeds the `credits` window (R100). */
  openRouterKey?: OpenRouterKeyInfo;
}

export interface DiscoveredServer {
  server: 'ollama' | 'lmstudio';
  baseUrl: string;
  models: number;
}

export interface PullReport {
  completedBytes: number;
  totalBytes: number | null;
}

/** What `core/provider-net` offers this module. Every failure is a `KodaError` of L04 §6. */
export interface ProviderNet {
  /**
   * The connection test of L04 §5.5. `fallback`: the model of the 1-token generation (a brand
   * without a list endpoint, or a custom endpoint whose `/models` is 404); one ledger row.
   */
  probe(
    target: NetTarget,
    options: { timeoutMs: number; fallback?: { slug: string; profile: ModelProfile } },
  ): Promise<ProbeResult>;
  /** L04 §5.4 step 1 (≤ 2,000 models; Zod-parsed by provider-net). */
  listModels(target: NetTarget, options: { timeoutMs: number }): Promise<ListedModel[]>;
  /** L04 §5.7: the loopback literals of `LOCAL_DISCOVERY_TARGETS`, 800 ms each. Never throws. */
  discoverLocal(): Promise<DiscoveredServer[]>;
  /** Ollama `POST /api/pull` (stream); fails `provider.pull_failed`. */
  pull(
    target: NetTarget,
    slug: string,
    onProgress: (report: PullReport) => void,
    signal: AbortSignal,
  ): Promise<void>;
  /** OpenRouter `GET /api/v1/key` with the key. */
  openRouterKey(target: NetTarget): Promise<OpenRouterKeyInfo>;
  /** The origin provider-net sends `target`'s key to; the vault secret is bound to it (L04 §7). */
  keyOrigin(target: NetTarget): string;
  /**
   * provider-net's base-URL policy (L04 §7), the one every stored URL passes: throws
   * `provider.invalid_url`, or `provider.insecure_url` for `http` with a key to a non-local host.
   */
  checkBaseUrl(raw: string, options: { hasKey: boolean }): CheckedUrl;
}

/** A base URL that passed the policy. */
export interface CheckedUrl {
  /** As stored: normalised, no trailing slash. */
  url: string;
  origin: string;
  /** A loopback literal or `localhost` name (discovery matches local connections on it). */
  loopback: boolean;
}

// ---------------------------------------------------------------------------------------------
// Needed: catalogue and price rules (package A)

/** A catalogue answer for one listed slug, already merged in L04 §5.3 order (overrides included). */
export interface CatalogueMatch {
  catalogueKey: string;
  profile: ModelProfile;
  /** `catalogue`, or `override` when a user override changed the profile. */
  source: 'catalogue' | 'override';
}

/** What was stated about the levels of one model; `levels: null` = nothing. */
export interface StatedLevels {
  brand: ProviderBrand;
  runtime: ModelProfile['runtime'];
  slug: string;
  levels: ModelProfile['efforts'] | null;
  preferred?: ModelProfile['defaultEffort'];
  maxOutput: number;
}

export interface CatalogueLookup {
  /**
   * The entry for `catalogueProvider/slug` or a known alias; `null` = unknown to the catalogue.
   * `brand` is the connection's (it selects the native effort family, L04 §5.6).
   */
  lookup(catalogueProvider: string, slug: string, brand: ProviderBrand): CatalogueMatch | null;
  /** The effort fields from the levels that a list or a program stated (L04 §5.4, §5.6). */
  stated(input: StatedLevels): Pick<ModelProfile, 'efforts' | 'defaultEffort' | 'effortMap'>;
  /** Runs `fn` after each catalogue refresh (L04 §5.4: a refresh resyncs connected connections). */
  onRefreshed(fn: () => void): () => void;
}

export interface PriceLookup {
  /** The rule in force now for a catalogue key (`user` beats `models.dev`), or `null` = unknown. */
  current(catalogueKey: string): { id: string; rule: PriceRule } | null;
}

// ---------------------------------------------------------------------------------------------
// Needed: secrets (L03 §3.1)

/** The `SecretStore` members this module calls; never `resolve` (that is provider-net's). */
export interface ProviderSecrets {
  authorizeForm(
    formId: string,
    clientId: string,
    target: { kind: 'provider-credential'; id?: string; probe?: boolean },
  ): string | undefined;
  /** Claims the form's refs for the credential and binds them to `allowedOrigins` (L03 §5.4). */
  claimForm(
    tx: WriteTx,
    formId: string,
    owner: { ownerKind: SecretOwnerKind; ownerId: string },
    options: { allowedOrigins: readonly string[] },
  ): Record<string, SecretRef>;
  peekForm(formId: string): Record<string, SecretRef>;
  /** Binds the owner's secrets with no destination yet to `allowedOrigins` (L03 §5.4). */
  bindUnbound(
    tx: WriteTx,
    owner: { ownerKind: SecretOwnerKind; ownerId: string },
    allowedOrigins: readonly string[],
  ): number;
  deleteOwned(
    tx: WriteTx,
    ownerKind: SecretOwnerKind,
    ownerId: string,
    principal: Principal,
  ): number;
}

/** Metadata of a credential's secret: never the value (L04 §2.2 `masked`, breakdown §6 Q17). */
export interface SecretInfo {
  /** The vault's hint (`sk-ant-…4f2a`), computed once when the value was stored. */
  hint(secretId: string): string | null;
  /** `locked` while the vault cannot decrypt; `missing` when the secret row is gone. */
  health(secretId: string): 'ok' | 'missing' | 'locked';
  /** Runs `fn` after every transition to `unlocked` (L03 AC 58). */
  onUnlocked(fn: () => void): () => void;
}

// ---------------------------------------------------------------------------------------------
// Needed: agents (L10) and model-policy (package C)

export interface AgentRef {
  id: string;
  name: string;
}

/** The agents' references to connections, credentials and models (L04 §5.2, §5.8). */
export interface AgentModelRefs {
  /** Non-deleted agents pinning `credentialId` (`agents.credential_id`). */
  pinsOfCredential(credentialId: string): AgentRef[];
  /** Agents whose model, fallback or pinned credential is on the connection. */
  usersOfConnection(connectionId: string, credentialIds: readonly string[]): AgentRef[];
  /** Clears `credential_id` of the agents that pin one of `credentialIds`, in `tx`. */
  unpinCredentials(tx: WriteTx, credentialIds: readonly string[], principal: Principal): string[];
}

/** model-policy's hooks, run in the providers transaction (L04 §5.8, breakdown §6 Q2). */
export interface DefaultsHooks {
  onConnectionRemoved(tx: WriteTx, connectionId: string, principal: Principal): void;
  /** Once per connection, at its first sync while `connected` (L04 §5.4 step 4). */
  onFirstConnected(tx: WriteTx, connectionId: string, principal: Principal): void;
  /** A model was enabled on, or a test passed for, a connected connection (R99; idempotent). */
  onModelsUsable(tx: WriteTx, connectionId: string, principal: Principal): void;
  /** Models disabled by the user or no longer listed by a sync (`fast`/`title` become null). */
  onModelsWithdrawn(tx: WriteTx, modelIds: readonly string[], principal: Principal): void;
}

// ---------------------------------------------------------------------------------------------
// Needed: storage jobs (L02 §3) and settings (L26)

export interface PullJobs {
  enqueue(
    input: {
      kind: string;
      payload: Record<string, JsonValue>;
      dedupKey: string;
      maxAttempts: number;
    },
    tx?: WriteTx,
  ): { id: string; deduped: boolean };
  get(id: string): { kind: string; payload: Record<string, JsonValue> } | undefined;
  snapshot(id: string): JobSnapshot | undefined;
  onChange(listener: (id: string) => void): () => void;
  register(
    kind: string,
    handler: (
      job: { id: string; payload: Record<string, JsonValue> },
      ctx: { setProgress(progress: { done: number; total: number | null; phase: string }): void },
    ) => Promise<void>,
  ): void;
  /** Wakes the runner after an enqueue. */
  poke(): void;
  /** Marks a job `cancelled` (its handler sees the change and stops). */
  cancel(id: string): void;
}

export interface ProviderSettings {
  /** `providers.testTimeoutSeconds` (5–60, default 20). */
  testTimeoutSeconds(): number;
}

// ---------------------------------------------------------------------------------------------
// Offered

export interface ConnectionInfo {
  id: string;
  brand: ProviderBrand;
  name: string;
  baseUrl: string | null;
  catalogueProvider: string | null;
  enabled: boolean;
  removable: boolean;
  status: ConnectionStatus;
  defaultCredentialId: string | null;
  defaultCredentialKind: CredentialKind | null;
}

export interface CredentialInfo {
  id: string;
  connectionId: string;
  kind: CredentialKind;
  status: CredentialStatus;
  rotateOnLimit: boolean;
  secret: SecretRef | null;
}

export interface ModelInfo {
  id: string;
  connectionId: string;
  slug: string;
  catalogueKey: string | null;
  profile: ModelProfile;
  profileSource: ProfileSource;
  enabled: boolean;
  available: boolean;
  priceRuleId: string | null;
}

/** For model-policy (C), the engine (M3) and the Status bar (L22). */
export interface ProviderDirectory {
  /** Every connection in list order (seeded brands first). */
  connections(): ConnectionInfo[];
  connection(id: string): ConnectionInfo | undefined;
  /** L04 §4.2 status `connected`. */
  isConnected(connectionId: string): boolean;
  credentials(connectionId: string): CredentialInfo[];
  credential(credentialId: string): CredentialInfo | undefined;
  model(modelId: string): ModelInfo | undefined;
  models(connectionId?: string): ModelInfo[];
}

/** L04 §3 internal ports for L05/L06. */
export interface CredentialSelection {
  /** §5.2: pinned → default → rotation (`rotate_on_limit = 1`) when the chosen one is unavailable. */
  selectCredential(
    connectionId: string,
    agent: { credentialId: string | null },
    unavailable?: ReadonlySet<string>,
  ): CredentialInfo | null;
  concurrency(connectionId: string): { maxInFlight: number; maxConcurrentRuns: number };
  /** Earliest known `resets_at` (ms) of an exhausted window of the credential, or `null`. */
  limitResetAt(credentialId: string): number | null;
}

/** Subscription probes never go through the native network adapter. */
export interface CliAccess {
  login(
    connectionId: string,
    label: string,
  ): Promise<{ value: { credentialId: string }; changeSeq: number }>;
  addAgent(
    name: string,
    command: string,
    args: string[],
  ): Promise<{ value: { connectionId: string }; changeSeq: number }>;
  probe(
    id: string,
    project?: boolean,
  ): Promise<{ signedIn: boolean; models: number; listing: CliListing[] }>;
  quota(id: string): Promise<{ key: string; used: number; resetsAt: string | null }[]>;
  expired(id: string): void;
  remove(tx: WriteTx, id: string): void;
  bind(apply: (connectionId: string, credentialId: string, models: CliListing[]) => void): void;
}
export interface CliListing {
  slug: string;
  /** How the program names a model whose slug is not its name. */
  name?: string;
  /** `null` = the program does not say; the catalogue or the rule of L04 §5.6 decides. */
  efforts: ModelProfile['efforts'] | null;
  defaultEffort: ModelProfile['defaultEffort'];
}
