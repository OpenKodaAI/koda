import type { Destination } from './connections/postgres';
import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import type { EffortLevel } from '@koda/contracts/entities/common';
import type { ModelDefaults, ModelProfile, Role } from '@koda/contracts/entities/model';
import type { PriceRule } from '@koda/contracts/entities/price';
import type {
  CredentialKind,
  CredentialStatus,
  CredentialView,
  ModelView,
  ProviderBrand,
  ProviderView,
  UsageWindowView,
} from '@koda/contracts/entities/provider';
import { BRANDS } from '@koda/contracts/providers/brands';
import { fail, type MockKernel } from './kernel';

/**
 * The mock Core's providers tables (L04 §2.1–§2.3, §2.9), in memory. Views are assembled the way
 * L04 §9 says the Core assembles them, so the screens and the contract suite see the same shapes
 * on both legs.
 */

export type ConnectionId = `prv_${string}`;
export type CredentialId = `crd_${string}`;
export type ModelId = `prv_${string}:${string}`;

/** What a key typed into the mock's Secure Form would do at the provider (never the key itself). */
export type ScriptedOutcome = 'ok' | 'auth' | 'timeout';

export interface MockConnection {
  id: ConnectionId;
  brand: ProviderBrand;
  name: string;
  baseUrl: string | null;
  enabled: boolean;
  removable: boolean;
  maxInFlight: number;
  maxConcurrentRuns: number | null;
  defaultCredentialId: CredentialId | null;
  modelsSyncedAt: number | null;
  /** Usage windows a source reported (the demo's subscription connection only). */
  usage: UsageWindowView[];
}

export interface MockCredential {
  id: CredentialId;
  connectionId: ConnectionId;
  kind: CredentialKind;
  label: string;
  masked: string | null;
  status: CredentialStatus;
  lastError: string | null;
  lastTestedAt: string | null;
  latencyMs: number | null;
  rotateOnLimit: boolean;
  plan: CredentialView['plan'] | null;
  outcome: ScriptedOutcome;
  /** Of a CLI. Without a host it belongs to this computer. */
  login?: {
    kind: InstallKind;
    isolated: boolean;
    hostId?: `hst_${string}`;
    observedAccount?: string;
  };
}

export interface MockModel {
  id: ModelId;
  connectionId: ConnectionId;
  catalogueKey: string | null;
  profile: ModelProfile;
  profileSource: ModelView['profileSource'];
  enabled: boolean;
  available: boolean;
  price: PriceRule | null;
}

export interface MockSecureForm {
  id: `sfm_${string}`;
  clientId: string;
  kind: string;
  targetId?: string;
  purpose: string;
  secretFields: string[];
  fieldNames: string[];
  state: 'pending' | 'submitted' | 'cancelled';
  expiresAt: number;
  /** After submit: the `masked` hint and the scripted outcome. The value itself is dropped. */
  hint: string | null;
  outcome: ScriptedOutcome | null;
  postgres?: Destination;
  claimed: boolean;
  /** A question of a host waits for this one. */
  onSubmit?: () => void;
}

export interface MockProvidersSeed {
  connections: MockConnection[];
  credentials: MockCredential[];
  models: MockModel[];
  defaults: ModelDefaults;
}

/** Ollama found by `discoverLocal` on the demo seed (L04 §5.7); the empty seed finds nothing. */
export interface MockLocalServer {
  brand: ProviderBrand;
  baseUrl: string;
  slugs: string[];
}

export class MockProviders {
  readonly connections: MockConnection[];
  readonly credentials: MockCredential[];
  readonly models: MockModel[];
  defaults: ModelDefaults;
  readonly forms = new Map<string, MockSecureForm>();
  /** User overrides per catalogue key (`setModelOverride`). */
  readonly overrides = new Map<string, Partial<ModelProfile>>();
  /** The newest user price rule written by `setPriceOverride`, per catalogue key. */
  readonly priceVersions = new Map<
    string,
    { id: string; version: number; rule: PriceRule | null }
  >();
  localServers: MockLocalServer[] = [];

  constructor(
    private readonly kernel: MockKernel,
    seed: MockProvidersSeed,
  ) {
    this.connections = seed.connections;
    this.credentials = seed.credentials;
    this.models = seed.models;
    this.defaults = seed.defaults;
  }

  private readonly originals = new WeakMap<
    MockModel,
    Pick<MockModel, 'profile' | 'profileSource'>
  >();

  applyOverride(row: MockModel) {
    const patch = row.catalogueKey && this.overrides.get(row.catalogueKey);
    const original = this.originals.get(row);
    if (!patch) {
      if (original) Object.assign(row, original);
      this.originals.delete(row);
      return;
    }
    if (!original)
      this.originals.set(row, { profile: row.profile, profileSource: row.profileSource });
    row.profile = { ...(original?.profile ?? row.profile), ...patch };
    row.profileSource = 'override';
  }

  connection(id: unknown): MockConnection {
    const found = this.connections.find((row) => row.id === id);
    if (!found) fail('provider.not_found', String(id));
    return found;
  }

  credential(id: unknown): MockCredential {
    const found = this.credentials.find((row) => row.id === id);
    if (!found) fail('provider.not_found', String(id));
    return found;
  }

  model(id: unknown): MockModel {
    const found = this.models.find((row) => row.id === id);
    if (!found) fail('provider.model_not_found', String(id));
    return found;
  }

  credentialsOf(connectionId: string): MockCredential[] {
    return this.credentials.filter((row) => row.connectionId === connectionId);
  }

  modelsOf(connectionId: string): MockModel[] {
    return this.models.filter((row) => row.connectionId === connectionId);
  }

  /** L04 §4.2 (derived). Local: `connected` while its server answers (the mock's always do). */
  status(connection: MockConnection): ProviderView['status'] {
    const credentials = this.credentialsOf(connection.id);
    if (credentials.length === 0) return 'disconnected';
    const fallback = credentials.find((row) => row.id === connection.defaultCredentialId);
    if (!fallback) return 'error';
    return fallback.status === 'error' || fallback.status === 'signed-out' ? 'error' : 'connected';
  }

  /** Records `providers` (every L04 command publishes it) and returns the changeSeq. */
  touch(entityId: string | null = null): number {
    return this.kernel.change('providers', entityId);
  }

  /** A user price can predate both the connection and its first model sync. */
  currentPrice(row: MockModel): PriceRule | null {
    if (row.profile.tier === 'local') return null;
    return this.userPrice(row) ?? row.price;
  }

  userPrice(row: MockModel): PriceRule | null {
    return (row.catalogueKey && this.priceVersions.get(row.catalogueKey)?.rule) || null;
  }

  modelView(row: MockModel): ModelView {
    const { profile } = row;
    const price = this.currentPrice(row);
    const local = profile.tier === 'local';
    const perMTok = (micro: number | undefined) => (micro === undefined ? null : micro / 1e6);
    const capabilities: ModelView['capabilities'] = [];
    if (profile.input.includes('image')) capabilities.push('vision');
    if (profile.tools) capabilities.push('tools');
    if (profile.efforts.length > 0) capabilities.push('reasoning');
    if (profile.input.includes('audio') || profile.output.includes('audio'))
      capabilities.push('audio');
    if (profile.code) capabilities.push('code');
    if (profile.tier === 'fast') capabilities.push('fast');
    return {
      id: row.id,
      providerId: row.connectionId,
      name: profile.name,
      slug: profile.slug,
      contextWindow: profile.contextWindow,
      runtime: profile.runtime,
      inputPricePerMTok: local ? 0 : perMTok(price?.base.input),
      outputPricePerMTok: local ? 0 : perMTok(price?.base.output),
      capabilities,
      enabled: row.enabled,
      tier: profile.tier,
      ...(profile.description ? { description: profile.description } : {}),
      efforts: [...profile.efforts],
      available: row.available,
      profileSource: row.profileSource,
      kind: profile.kind,
      deprecated: profile.deprecated,
    };
  }

  credentialView(row: MockCredential, connection: MockConnection): CredentialView {
    return {
      id: row.id,
      connectionId: row.connectionId,
      kind: row.kind,
      label: row.label,
      ...(row.masked ? { masked: row.masked } : {}),
      status: row.status,
      ...(row.lastError ? { lastError: row.lastError } : {}),
      ...(row.lastTestedAt ? { lastTestedAt: row.lastTestedAt } : {}),
      ...(row.latencyMs !== null ? { latencyMs: row.latencyMs } : {}),
      isDefault: connection.defaultCredentialId === row.id,
      rotateOnLimit: row.rotateOnLimit,
      ...(row.plan ? { plan: row.plan } : {}),
    };
  }

  /** L04 §9 view assembly. `description` is the brand's i18n key; custom: the base URL host. */
  providerView(connection: MockConnection): ProviderView {
    const credentials = this.credentialsOf(connection.id);
    const fallback = credentials.find((row) => row.id === connection.defaultCredentialId);
    const kind = fallback?.kind ?? BRANDS[connection.brand].credentialKinds[0] ?? 'api-key';
    const auth: ProviderView['auth'] =
      kind === 'cli' ? 'subscription' : kind === 'local' ? 'local' : 'api-key';
    const usageState: ProviderView['usageState'] =
      connection.usage.length > 0
        ? connection.usage.some((window) => window.stale)
          ? 'stale'
          : 'reported'
        : kind === 'cli'
          ? 'unknown'
          : 'not-applicable';
    const baseUrl = connection.baseUrl ?? BRANDS[connection.brand].defaultBaseUrl;
    return {
      id: connection.id,
      brand: connection.brand,
      name: connection.name,
      description: describe(connection),
      status: this.status(connection),
      auth,
      ...(fallback?.masked ? { maskedKey: fallback.masked } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(fallback?.plan ? { plan: fallback.plan } : {}),
      usage: connection.usage.map((window) => ({ ...window })),
      models: this.modelsOf(connection.id).map((row) => this.modelView(row)),
      credentials: credentials.map((row) => this.credentialView(row, connection)),
      usageState,
      enabled: connection.enabled,
      removable: connection.removable,
      maxInFlight: connection.maxInFlight,
      maxConcurrentRuns: connection.maxConcurrentRuns ?? (kind === 'cli' ? 2 : 4),
    };
  }

  /** Roles whose default names `modelId` (L04 §3 `modelUsage.defaults`). */
  rolesOf(modelId: string): Role[] {
    const roles: Role[] = ['chat', 'coding', 'fast', 'title'];
    return roles.filter((role) => this.defaults[role] === modelId);
  }
}

function describe(connection: MockConnection): string {
  if (connection.brand !== 'custom') return `providers:brand.${connection.brand}.description`;
  try {
    return connection.baseUrl ? new URL(connection.baseUrl).host : '';
  } catch {
    return '';
  }
}

/** The effort a profile defaults to: `medium` when listed, else its middle level (§2.6 rule). */
export function defaultEffortOf(efforts: readonly EffortLevel[]): EffortLevel | null {
  if (efforts.length === 0) return null;
  if (efforts.includes('medium')) return 'medium';
  return efforts[Math.floor((efforts.length - 1) / 2)] ?? null;
}
