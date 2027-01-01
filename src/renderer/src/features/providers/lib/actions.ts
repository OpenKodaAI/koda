import type { MessageRef, ModelDefaults, Provider, ReasoningEffort } from '@/domain';
import { toast } from '@/design-system/primitives';
import { errorCode, providerCommands, type ProviderRole } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

/**
 * Providers page changes (L04 §3), each one Core command through the data layer. The `providers`
 * feed topic refreshes the cached views, so nothing is patched here; a refusal shows its
 * catalogued message (L00 §4.5).
 */

/** The text of a refusal: the `errors` message of its code and params. */
export const errorText = (code: string, params: Record<string, unknown> = {}): string =>
  translateMessage({ key: code, params: params as NonNullable<MessageRef['params']> });

export function reportError(error: unknown): void {
  const params =
    (error as { messageRef?: { params?: Record<string, unknown> } } | undefined)?.messageRef
      ?.params ?? {};
  toast({ tone: 'danger', title: errorText(errorCode(error) ?? 'core.internal', params) });
}

async function attempt<T>(run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    reportError(error);
    return undefined;
  }
}

export const setModelEnabled = (modelId: string, enabled: boolean) =>
  attempt(() => providerCommands.setModelEnabled(modelId, enabled));

export const setDefault = (role: ProviderRole, modelId: string | null) =>
  attempt(() => providerCommands.setDefaultModel(role, modelId));

export const setFallback = (
  current: ModelDefaults['fallback'],
  patch: Partial<ModelDefaults['fallback']>,
) => attempt(() => providerCommands.setFallback({ ...current, ...patch }));

export const setDefaultEffort = (effort: ReasoningEffort) =>
  attempt(() => providerCommands.setDefaultEffort(effort));

/** Refusals of a base-URL change shown under the field rather than as a toast (L04 §6). */
const FIELD_ERRORS = new Set(['provider.key_origin_changed']);

/**
 * Saves a base URL. Answers the error code when the Core refuses the address in a way the field
 * explains (a saved key bound to the old origin, L04 §7), else null; other refusals are toasts.
 */
export async function setBaseUrl(providerId: string, baseUrl: string): Promise<string | null> {
  try {
    await providerCommands.updateConnection(providerId, { baseUrl: baseUrl.trim() || null });
    return null;
  } catch (error) {
    const code = errorCode(error);
    if (code !== undefined && FIELD_ERRORS.has(code)) return code;
    reportError(error);
    return null;
  }
}

/** How many runs and requests the connection takes at the same time (L04 §5.10). */
export const setConcurrency = (
  providerId: string,
  patch: { maxInFlight?: number; maxConcurrentRuns?: number },
) => attempt(() => providerCommands.updateConnection(providerId, patch));

export const syncModels = (providerId: string) =>
  attempt(() => providerCommands.syncModels(providerId));

export const setDefaultCredential = (providerId: string, credentialId: string) =>
  attempt(() => providerCommands.setDefaultCredential(providerId, credentialId));

export const updateCredential = (
  credentialId: string,
  patch: Parameters<typeof providerCommands.updateCredential>[1],
) => attempt(() => providerCommands.updateCredential(credentialId, patch));

/**
 * "Remove provider": a hand-added connection goes; a built-in brand row stays and loses its
 * credentials (L04 §2.1). Agents pinned to it are unpinned (the dialog says they switch to the
 * fallback).
 */
export async function removeProvider(provider: Provider): Promise<boolean> {
  const done = await attempt(async () => {
    if (provider.removable) {
      await providerCommands.removeConnection(provider.id, true);
      return true;
    }
    for (const credential of provider.credentials) {
      await providerCommands.removeCredential(credential.id, true);
    }
    return true;
  });
  return done === true;
}
