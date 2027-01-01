import type { EffortLevel } from '@koda/contracts/entities/common';
import type {
  ConnectionKind,
  CredentialKind,
  PlanInput,
  ProviderBrand,
} from '@koda/contracts/entities/provider';
import type { Model, ModelDefaults, Provider, ProviderCredential } from '@/domain';
import { runCommand } from './data/hooks';
import { readQuery } from './data/read';
import type { InputOf } from './procedures';
import { coreEntityId, coreModelId, legacyEntityId } from './legacy/fixture-ids';
import { toDefaultsView, toModelView, toProviderView } from './providers';

/**
 * Providers commands for the screens (L04 §3), with the web target's fixture slugs mapped back to
 * the Core's ids. Every command goes through `runCommand` (L30 §4): the `providers` feed topic
 * refreshes the cached lists, so callers need not patch anything themselves.
 */

type Id<T extends string> = T & string;
const connectionId = (id: string) => coreEntityId('prv', id) as Id<`prv_${string}`>;
const modelId = (id: string) => coreModelId(id) as Id<`prv_${string}:${string}`>;
const credentialId = (id: string) => id as Id<`crd_${string}`>;

export type ProviderRole = keyof Pick<ModelDefaults, 'chat' | 'coding' | 'fast' | 'title'>;

export async function setModelEnabled(id: string, enabled: boolean): Promise<Model> {
  return toModelView(
    await runCommand('providers.setModelEnabled', { modelId: modelId(id), enabled }),
  );
}

export async function setDefaultModel(role: ProviderRole, id: string | null) {
  const value = await runCommand('providers.setDefault', {
    role,
    modelId: id === null ? null : modelId(id),
  });
  return toDefaultsView(value);
}

export async function setFallback(input: {
  modelId: string | null;
  enabled: boolean;
  allowCrossing?: boolean;
}): Promise<ModelDefaults> {
  const value = await runCommand('providers.setFallback', {
    modelId: input.modelId === null ? null : modelId(input.modelId),
    enabled: input.enabled,
    ...(input.allowCrossing === undefined ? {} : { allowCrossing: input.allowCrossing }),
  });
  return toDefaultsView(value);
}

export async function setDefaultEffort(effort: EffortLevel): Promise<ModelDefaults> {
  return toDefaultsView(await runCommand('providers.setDefaultEffort', { effort }));
}

export async function addConnection(input: {
  kind: Exclude<ConnectionKind, 'acp'>;
  name: string;
  brand?: ProviderBrand;
  baseUrl?: string;
}): Promise<Provider> {
  return toProviderView(await runCommand('providers.addConnection', input));
}

export async function updateConnection(
  id: string,
  patch: {
    name?: string;
    baseUrl?: string | null;
    enabled?: boolean;
    maxInFlight?: number;
    maxConcurrentRuns?: number;
  },
): Promise<Provider> {
  return toProviderView(
    await runCommand('providers.updateConnection', { id: connectionId(id), ...patch }),
  );
}

export async function removeConnection(id: string, force = false): Promise<string[]> {
  const value = await runCommand('providers.removeConnection', {
    id: connectionId(id),
    ...(force ? { force } : {}),
  });
  return value.unpinnedAgents.map(legacyEntityId);
}

/** Claims a submitted Secure Form (`secretFormId`) as the connection's credential (L04 §5.2). */
export async function addCredential(input: {
  connectionId: string;
  kind: CredentialKind;
  label: string;
  secretFormId?: string;
}): Promise<ProviderCredential> {
  const value = await runCommand('providers.addCredential', {
    connectionId: connectionId(input.connectionId),
    kind: input.kind,
    label: input.label,
    ...(input.secretFormId ? { secretFormId: input.secretFormId as Id<`sfm_${string}`> } : {}),
  });
  return { ...value, connectionId: input.connectionId };
}

export async function updateCredential(
  id: string,
  patch: { label?: string; rotateOnLimit?: boolean; plan?: PlanInput },
): Promise<void> {
  await runCommand('providers.updateCredential', { id: credentialId(id), ...patch });
}

export async function setDefaultCredential(connection: string, id: string): Promise<void> {
  await runCommand('providers.setDefaultCredential', {
    connectionId: connectionId(connection),
    credentialId: credentialId(id),
  });
}

export async function removeCredential(id: string, force = false): Promise<string[]> {
  const value = await runCommand('providers.removeCredential', {
    id: credentialId(id),
    ...(force ? { force } : {}),
  });
  return value.unpinnedAgents.map(legacyEntityId);
}

/** `providers.test` (L04 §5.5): never throws a provider error; it is in the result. */
export type ConnectionTest =
  | { ok: true; latencyMs: number; models: number }
  | { ok: false; code: string; params: Record<string, unknown> };

export async function testConnection(
  target:
    | { credentialId: string }
    | {
        draft: {
          brand: ProviderBrand;
          kind: CredentialKind;
          baseUrl?: string;
          secretFormId?: string;
        };
      },
): Promise<ConnectionTest> {
  const input =
    'credentialId' in target
      ? { credentialId: credentialId(target.credentialId) }
      : {
          draft: {
            ...target.draft,
            ...(target.draft.secretFormId
              ? { secretFormId: target.draft.secretFormId as Id<`sfm_${string}`> }
              : {}),
          },
        };
  const value = await runCommand('providers.test', input);
  if (value.ok) return value;
  return { ok: false, code: value.error.code, params: { ...(value.error.message.params ?? {}) } };
}

export async function syncModels(id: string): Promise<void> {
  await runCommand('providers.syncModels', { connectionId: connectionId(id) });
}

export async function discoverLocal() {
  return (await runCommand('providers.discoverLocal', {})).found;
}

export async function pullModel(id: string, slug: string): Promise<string> {
  return (await runCommand('providers.pullModel', { connectionId: connectionId(id), slug })).jobId;
}

/** Stops a queued or running pull (L04 §5.7); its progress stream ends `cancelled`. */
export async function cancelPull(jobId: string): Promise<void> {
  await runCommand('providers.cancelPull', { jobId: jobId as `job_${string}` });
}

/**
 * The effort a model will run at for a saved level (L04 §5.6): `effective` null when the model has
 * no reasoning control; `adjusted` when the saved level was rounded (the `effort.adjusted` toast).
 */
export async function resolveEffort(
  id: string,
  effort: EffortLevel,
): Promise<{ effective: EffortLevel | null; adjusted: boolean }> {
  return readQuery('providers.resolveEffort', { modelId: modelId(id), effort });
}

/** The models who name this one, for the drawer's "Used by" (L04 §3 `modelUsage`). */
export async function modelUsage(id: string) {
  const value = await readQuery('providers.modelUsage', { modelId: modelId(id) });
  return {
    agents: value.agents.map((agent) => ({ ...agent, id: legacyEntityId(agent.id) })),
    defaults: value.defaults,
  };
}

/** What the person says about a model, instead of the published list. An empty patch ends it. */
export async function setModelFacts(
  catalogueKey: string,
  patch: InputOf<'providers.setModelOverride'>['patch'],
): Promise<void> {
  await runCommand('providers.setModelOverride', { catalogueKey, patch });
}

/** The person's price of a model. Null brings the published one back. */
export async function setModelPrice(
  catalogueKey: string,
  rule: InputOf<'providers.setPriceOverride'>['rule'],
): Promise<void> {
  await runCommand('providers.setPriceOverride', { catalogueKey, rule });
}
