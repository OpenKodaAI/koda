import type { CheckedBaseUrl } from './url-policy';
import type { LanguageModel } from 'ai';
import type { EffortLevel, ModelProfile } from '@koda/contracts/entities/model';
import type { CredentialKind, TestProviderBrand } from '@koda/contracts/entities/provider';
import type {
  UsageCounts,
  UsageEventInput,
  UsagePurpose,
  UsageSource,
} from '@koda/contracts/entities/usage';
import type { SecretRef } from '@koda/contracts/entities/vault';
import type { KodaError } from '../kernel';

/**
 * Ports of `core/provider-net` (M2 breakdown §3 D): the only Core module that opens sockets or
 * imports the AI SDK. Others reach vendors through `ProviderNet`; nothing here ever returns a key.
 * Keys are resolved from the vault per request, inside the funnel, and attached only to the
 * credential's own connection origin.
 */

// ---------------------------------------------------------------------------------------------
// Inputs: connections and credentials as provider-net needs them (built by package B from rows)

/** A connection, stored or a draft under test. */
export interface NetConnection {
  /** `prv_…`; `null` for a draft (`providers.test({ draft })`): its base URL is allowed for that call. */
  id: string | null;
  brand: TestProviderBrand;
  /** Stored `base_url`; `null` = the brand default (or `KODA_TEST_PROVIDER_BASE` in test builds). */
  baseUrl: string | null;
  /** `catalog` | `custom` | `local`: decides the probe and the listing (L04 §5.1, §5.5). */
  kind: 'catalog' | 'custom' | 'local';
  /** Display name, for the ledger's `provider_label`. */
  name?: string | undefined;
  /** `max_in_flight` (L04 §2.1, 1–32, default 4): the AIMD limiter's ceiling. */
  maxInFlight?: number | undefined;
}

export interface NetCredential {
  /** `crd_…`; `null` for a draft. */
  id: string | null;
  kind: CredentialKind;
  /** `secret://sec_…` of an `api-key` credential; never the value. */
  secretRef: SecretRef | null;
}

/** A fresh receipt per billed knowledge call. Contains no provider or request data. */
export interface MediaDelivery {
  possibleCharge: boolean;
}

/** A model to call: package B resolves `modelId` to its row, connection and selected credential. */
export interface ModelTarget {
  delivery?: MediaDelivery;
  /** `<prv_id>:<slug>`; a draft's 1-token test uses the slug alone. */
  modelId: string;
  slug: string;
  profile: ModelProfile;
  connection: NetConnection;
  credential: NetCredential | null;
  /** Who pays (L21 §2.1): `api` key, `local` server; `subscription` is a CLI runtime (M6). */
  source: UsageSource;
}

// ---------------------------------------------------------------------------------------------
// Offered

/** One model as a vendor or local server lists it (L04 §5.4 step 1); bounded and Zod-parsed. */
export interface ListedModel {
  slug: string;
  name?: string | undefined;
  contextWindow?: number | undefined;
  maxOutput?: number | undefined;
  /** The effort levels that the listing states (Anthropic `capabilities.effort`). */
  efforts?: EffortLevel[] | undefined;
  /** The listing states tool support (OpenRouter `supported_parameters`, Ollama `capabilities`). */
  tools?: boolean | undefined;
  vision?: boolean | undefined;
  webSearch?: boolean | undefined;
  thinking?: boolean | undefined;
  /** Google `supportedGenerationMethods`, LM Studio `type`: non-chat models are not `chat`. */
  kind?: 'chat' | 'embedding' | undefined;
  /** LM Studio `state === 'loaded'`. */
  loaded?: boolean | undefined;
}

export type ProbeResult =
  | {
      ok: true;
      latencyMs: number;
      models: number;
      /** OpenRouter's probe is `/key`: its answer also feeds the `credits` window (R100). */
      openRouterKey?: OpenRouterKeyInfo | undefined;
    }
  | { ok: false; error: KodaError };

export interface ProbeInput {
  connection: NetConnection;
  credential: NetCredential | null;
  /** Setting `providers.testTimeoutSeconds` × 1000 (5–60 s, default 20 s). */
  timeoutMs: number;
  /**
   * L04 §5.5: a `custom` endpoint whose `/models` is 404 (or a brand without a list) is tested with
   * one 1-token generation of this model, which writes one ledger row `connection-test`.
   */
  oneTokenModel?: ModelTarget | undefined;
}

export interface DiscoveredServer {
  server: 'ollama' | 'lmstudio';
  /** Connection brand: `ollama`, or `custom` with the LM Studio preset. */
  brand: 'ollama' | 'custom';
  /** The base URL a connection would store (`http://127.0.0.1:1234/v1` for LM Studio). */
  baseUrl: string;
  models: ListedModel[];
}

export interface PullProgress {
  status: string;
  completedBytes: number | null;
  totalBytes: number | null;
}

/** OpenRouter `GET /api/v1/key` (L04 §5.11; `m2-verify` item 6). USD as reported. */
export interface OpenRouterKeyInfo {
  limitUsd: number | null;
  usageUsd: number;
  /** `daily` | `weekly` | `monthly` or `null` (no reset period: no window). */
  limitReset: string | null;
}

/** `CatalogueFetch` for package A (L04 §5.3; L03 §5.11 consumer `catalogue`). */
export type CatalogueFetchResult =
  | { status: 'not-modified' }
  /** `body` is the decoded JSON bytes (gzip already undone), at most 25 MB. */
  | { status: 'ok'; body: Uint8Array; etag: string | null };

export interface CatalogueFetch {
  fetchCatalogue(input: { etag?: string | null | undefined }): Promise<CatalogueFetchResult>;
}

export interface OneShotInput {
  delivery?: MediaDelivery | undefined;
  /** `<prv_id>:<slug>`, resolved through `ModelTargets` (package B). */
  modelId: string;
  /** Required: a model call without a ledger purpose does not compile (L21 §5.1, AC 2). */
  purpose: UsagePurpose;
  prompt: string;
  file?: { bytes: Uint8Array; mime: string };
  system?: string | undefined;
  maxOutputTokens: number;
  /** Rounded to the model's levels and mapped to `providerOptions` by `Effort` (package A). */
  effort?: EffortLevel | undefined;
  attribution?: UsageEventInput['attribution'];
  /** L21 §5.2 key; default `<purpose>:<ulid>:0:1:<slug>:0`. */
  idempotencyKey?: string | undefined;
  signal?: AbortSignal | undefined;
  /**
   * Called in the turn that writes the ledger row, with the part of the call (0 to 1) that is still
   * to come: until then the call counts in the budgets as it was estimated (L09 §5.13, R5755).
   */
  settle?: ((left?: number) => void) | undefined;
}

export interface OneShotResult {
  text: string;
  /** As written to the ledger; `null` when the vendor reported none. */
  usage: UsageCounts | null;
  latencyMs: number;
}

type MediaInput = Pick<OneShotInput, 'modelId' | 'signal' | 'attribution' | 'settle'>;
export interface ModelMedia {
  transcribe(
    input: MediaInput & {
      delivery?: MediaDelivery | undefined;
      audio: Uint8Array;
      mime: string;
      language?: string | undefined;
    },
  ): Promise<string>;
  speak(input: MediaInput & { text: string; voice?: string | undefined }): Promise<Uint8Array>;
  embed(input: MediaInput & { texts: string[]; mode: 'query' | 'passage' }): Promise<number[][]>;
}
export interface ProviderNet extends CatalogueFetch {
  media: ModelMedia;
  /** L04 §5.5 connection test. Never throws: failures come back as `{ ok: false, error }`. */
  probe(input: ProbeInput): Promise<ProbeResult>;
  /** L04 §5.4 step 1 listing (15 s, ≤ 2,000 models). Throws `KodaError` (`provider.*`). */
  listModels(connection: NetConnection, credential: NetCredential | null): Promise<ListedModel[]>;
  /** L04 §5.7: loopback literals only, 800 ms, in parallel; never creates a connection. */
  discoverLocal(): Promise<DiscoveredServer[]>;
  /** L04 §5.7 Ollama pull: resolves on `success`, fails `provider.pull_failed`/`not_local`. */
  pull(
    connection: NetConnection,
    slug: string,
    options: { onProgress: (p: PullProgress) => void; signal?: AbortSignal | undefined },
  ): Promise<void>;
  /** L04 §5.11 OpenRouter key info (feeds the `credits` window). */
  openRouterKey(connection: NetConnection, credential: NetCredential): Promise<OpenRouterKeyInfo>;
  /** An AI SDK 7 model whose every request goes through the funnel (M3's native runtime). */
  languageModel(target: ModelTarget): LanguageModel;
  /** One call, one ledger row (`UsageRecorder.record`), effort applied (M2: connection test). */
  oneShot(input: OneShotInput): Promise<OneShotResult>;
  /**
   * The origin a key on this connection is sent to (scheme, host, port of its effective base URL;
   * a test build's `KODA_TEST_PROVIDER_BASE` included). Providers binds the vault secret to it
   * (L03 §5.4, L04 §7). Throws `provider.invalid_url` like any call would.
   */
  keyOrigin(connection: NetConnection): string;
  /**
   * The base-URL policy of L04 §7 (the only one: providers checks a URL with it before storing
   * it). Throws `provider.invalid_url`, or `provider.insecure_url` for `http` with a key to a host
   * that is not local.
   */
  checkBaseUrl(raw: string, options: { hasKey: boolean }): CheckedBaseUrl;
  /** Drops pooled sockets (Core shutdown). */
  close(): void;
}

// ---------------------------------------------------------------------------------------------
// Needed

/** Package F: the ledger's write path (L21 §3 `record`). */
export interface UsageRecorder {
  record(event: UsageEventInput): unknown;
}

/** JSON object fragments keyed by provider, as `providerOptions` takes them. */
export type ProviderOptionsFragment = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** Package A: effort rounding and the native mapping of L04 §5.6. */
export interface EffortMapper {
  resolve(
    saved: EffortLevel,
    efforts: readonly EffortLevel[],
  ): { effective: EffortLevel | null; adjusted: boolean };
  /** The exact `providerOptions` fragment for `level` on this model, or `null` to send nothing. */
  native(profile: ModelProfile, level: EffortLevel): ProviderOptionsFragment | null;
}

/** Package B: resolves a model id to its call target (row, connection, selected credential). */
export interface ModelTargets {
  /** Throws `provider.model_not_found` / `model.unavailable` like B's commands. */
  target(
    modelId: string,
    credentialId?: string,
    runId?: string,
  ): ModelTarget | Promise<ModelTarget>;
}

/** Package B: hosts of user-configured base URLs as stored (the egress allow-list's user part). */
export interface UserEndpointHosts {
  hosts(): readonly string[];
}
