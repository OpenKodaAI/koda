import type {
  EffortLevel,
  ModelDefaults,
  ModelKind,
  ModelRuntime,
  ModelTier,
  Role,
} from '@koda/contracts/entities/model';
import type { ConnectionStatus, CredentialStatus } from '@koda/contracts/entities/provider';
import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import type { UsageSource } from '@koda/contracts/entities/usage';
import type { Principal } from '@koda/contracts/principal';
import type { DefaultsAccessRow } from '@koda/contracts/rpc/providers';
import type { CommandResult, WriteTx } from '../db';

/**
 * Ports of model-policy (L04 §5.8, §5.9; M2 breakdown §3 C). Offered: the five `providers.*`
 * procedures of package C (`ModelPolicyService`), the internal ports `resolveRole`,
 * `isReachable` and `isCrossingHop` (`ModelPolicy`), the hooks providers calls inside its own
 * transactions (`DefaultsHooks`), the `providers.setDefault` access row, and the `ModelCatalog`
 * and `ModelCheck` shapes agents and the engine consume. Needed: a narrow read of package B's
 * `ProviderDirectory` and of the agents' model references.
 */

// ---------------------------------------------------------------------------------------------
// Needed

/** One `models` row as model-policy reads it (L04 §2.3, profile fields of §2.6). */
export interface DirectoryModel {
  /** `<prv_id>:<slug>`. */
  id: string;
  connectionId: string;
  kind: ModelKind;
  tier: ModelTier;
  /** A CLI pin can also serve a slug discovered with a native credential. */
  runtime: ModelRuntime;
  enabled: boolean;
  available: boolean;
}

/** One provider connection (L04 §2.1) with its derived status (§4.2). */
export interface DirectoryConnection {
  id: string;
  enabled?: boolean;
  /** `Provider.status` of L04 §4.2. */
  status: ConnectionStatus;
  defaultCredentialId: string | null;
  /** L21 `source` of a call on the default credential; null when there is no credential. */
  source: UsageSource | null;
}

export interface DirectoryCredential {
  id: string;
  connectionId: string;
  status: CredentialStatus;
  /** L21 `source` of a call on this credential (`cli` → subscription, local → local, else api). */
  source: UsageSource;
}

/** Fresh, locally verified installation facts. No probe or account fallback. */
export interface RoleInstallation {
  credentialId: string;
  connectionId: string;
  hostId: string | null;
  runtime: Exclude<ModelRuntime, 'native'>;
  installation: InstallKind;
  oneShot: boolean;
  version: string | null;
  revision: string;
}

/**
 * What model-policy reads of providers' `ProviderDirectory` (package B). Reads are synchronous
 * on the writer connection, so inside a hook they see the caller's uncommitted rows.
 */
export interface PolicyDirectory {
  /** Every connection, in `providers.list` order. */
  connections(): DirectoryConnection[];
  connection(id: string): DirectoryConnection | undefined;
  /** The `models` row, or undefined when there is none. */
  model(modelId: string): DirectoryModel | undefined;
  /** The connection's `models` rows, in `providers.models` order. */
  models(connectionId: string): DirectoryModel[];
  credential(id: string): DirectoryCredential | undefined;
  facts?(credentialId: string, host: null): RoleInstallation;
}

/** An agent's model choice as model-policy reads it (L10 §2 columns). */
export interface AgentModelRef {
  id: string;
  name: string;
  providerId: string | null;
  modelId: string | null;
  credentialId: string | null;
  fallbackModelId: string | null;
  fallbackAllowCrossing: boolean;
}

/** The agents' references to models (agents module; not deleting rows). */
export interface AgentModelRefs {
  get(agentId: string): AgentModelRef | undefined;
  /** Agents whose primary or fallback model is `modelId`, in team order. */
  referencing(modelId: string): AgentModelRef[];
}

// ---------------------------------------------------------------------------------------------
// Offered

/** One end of a hop: a model and the credential it is called with (null = the default). */
export interface Hop {
  modelId: string;
  credentialId?: string | null;
}

/** L04 §3 `resolveRole`: what a role resolves to now. */
export interface ResolvedRole {
  modelId: string;
  runtime: ModelRuntime;
  cli?: Pick<RoleInstallation, 'credentialId' | 'installation' | 'revision'>;
}

/** The internal ports of L04 §3 that model-policy owns. */
export interface ModelPolicy {
  /**
   * §5.8 resolution chain; with `forModelId` (P) a `fast`/`title` call keeps to models reachable
   * from P ("Boundary for one-shot calls"). `null` for `fast`/`title` when nothing qualifies (the
   * caller applies its degraded rule); `provider.no_model` for `chat`/`coding`.
   */
  resolveRole(role: Role, opts?: { forModelId?: string; agentId?: string }): ResolvedRole | null;
  /** §5.9 "Reachable models" for a run of `agentId` on `fromModelId`. */
  isReachable(fromModelId: string, toModelId: string, agentId: string | null): boolean;
  /** §5.9 crossing rule: another connection, or a subscription/local source to a billed one. */
  isCrossingHop(from: Hop, to: Hop): boolean;
}

/**
 * Called by providers (package B) inside its own transaction, after its rows changed. Each emits
 * `provider.defaults_changed` per changed role and publishes `providers`.
 */
export interface DefaultsHooks {
  /** §5.8: `chat`/`coding` on the connection re-resolve by the chain; `fast`/`title` become null. */
  onConnectionRemoved(tx: WriteTx, connectionId: string, principal: Principal): void;
  /**
   * R99: the connection's first connect (L04 §5.4 step 4: its first sync while `connected`; once
   * per connection). An unset `chat`/`coding` becomes its first enabled flagship (else model);
   * roles already set are never changed.
   */
  onFirstConnected(tx: WriteTx, connectionId: string, principal: Principal): void;
  /**
   * R99, §5.8: a model became usable on a connected connection after its first connect (the user
   * enabled one, or a test passed). Same rule as `onFirstConnected`: fills only unset
   * `chat`/`coding`; idempotent, so it may run any number of times.
   */
  onModelsUsable(tx: WriteTx, connectionId: string, principal: Principal): void;
  /** §5.8: a `fast`/`title` default naming a model now disabled or unavailable becomes null. */
  onModelsWithdrawn(tx: WriteTx, modelIds: readonly string[], principal: Principal): void;
}

/** The `providers.setDefault` stored row for the interceptor's `AccessLoader` (L01 §3.2). */
export interface DefaultsAccessLoader {
  load(input: unknown): DefaultsAccessRow | undefined;
}

/** `providers.modelUsage` output. */
export interface ModelUsage {
  agents: { id: string; name: string; as: 'primary' | 'fallback' }[];
  defaults: Role[];
}

export interface SetDefaultInput {
  role: Role;
  modelId: string | null;
}

export interface SetFallbackInput {
  modelId: string | null;
  enabled: boolean;
  allowCrossing?: boolean | undefined;
}

/** The five `providers.*` procedures of package C, with parsed input. */
export interface ModelPolicyService {
  defaults(): ModelDefaults;
  modelUsage(input: { modelId: string }): ModelUsage;
  setDefault(input: SetDefaultInput, principal: Principal): CommandResult<ModelDefaults>;
  setFallback(input: SetFallbackInput, principal: Principal): CommandResult<ModelDefaults>;
  setDefaultEffort(
    input: { effort: EffortLevel },
    principal: Principal,
  ): CommandResult<ModelDefaults>;
}

/** A model choice of an agent (L10 §2), for the crossing check of `agents.update`. */
export interface ModelChoice {
  providerId: string | null;
  modelId: string | null;
  credentialId: string | null;
}

/** The `ModelCatalog` agents consume (L10 §6 `modelStatus`, §5.1 availability, crossing). */
export interface PolicyModelCatalog {
  status(providerId: string, modelId: string): 'ok' | 'missing' | 'provider-disconnected';
  isModelAvailable(modelId: string, providerId: string | null): boolean;
  defaultChat(): { providerId: string; modelId: string } | null;
  crosses(from: ModelChoice, to: ModelChoice): boolean;
}

/** The engine's `ModelCheck` (L06 §3 `model.unavailable`). */
export interface PolicyModelCheck {
  isAvailable(modelId: string, connectionId: string | null): boolean;
  hasConnection(connectionId: string): boolean;
}
