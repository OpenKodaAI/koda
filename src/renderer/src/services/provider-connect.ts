import type { ProviderBrand } from '@/domain';
import { runCommand } from './data/hooks';
import {
  addConnection,
  addCredential,
  removeCredential,
  setDefaultCredential,
  testConnection,
  type ConnectionTest,
} from './provider-commands';
import { submitProviderKey } from './secure-form';

/**
 * The connect flows the Providers page and onboarding share (L04 §5.2, §5.5; L26 §5.9): a typed
 * key goes through the Secure Form, is tested as a draft, and only then claimed by
 * `providers.addCredential` (R101: on the seeded brand row, never a new connection). A failed
 * test cancels the form, so the vault keeps nothing.
 */

export type ConnectOutcome =
  | { ok: true; models: number; latencyMs: number }
  | { ok: false; code: string; params: Record<string, unknown> };

/** A credential label not used yet on the connection ("API key", "API key 2", …). */
export function uniqueLabel(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map((label) => label.trim().toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n += 1) {
    const label = `${base} ${n}`;
    if (!used.has(label.toLowerCase())) return label;
  }
}

async function cancelForm(requestId: string): Promise<void> {
  await runCommand('secrets.cancelRequested', { requestId: requestId as `sfm_${string}` }).catch(
    () => undefined,
  );
}

/**
 * Tests `key` against `brand` and, when it answers, stores it as a credential of `connectionId`.
 * `replace`: the credential the new one supersedes (made default, then removed when nothing pins
 * it).
 */
export async function connectWithKey(input: {
  connectionId: string;
  brand: ProviderBrand;
  key: string;
  label: string;
  baseUrl?: string;
  replace?: string;
}): Promise<ConnectOutcome> {
  const formId = await submitProviderKey(input.key, input.connectionId);
  const test: ConnectionTest = await testConnection({
    draft: {
      brand: input.brand,
      kind: 'api-key',
      secretFormId: formId,
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    },
  });
  if (!test.ok) {
    await cancelForm(formId);
    return test;
  }
  const credential = await addCredential({
    connectionId: input.connectionId,
    kind: 'api-key',
    label: input.label,
    secretFormId: formId,
  });
  if (input.replace) {
    await setDefaultCredential(input.connectionId, credential.id);
    // Still pinned by an agent: the old credential stays until the user removes it.
    await removeCredential(input.replace).catch(() => undefined);
  }
  return test;
}

/** A local server row (Ollama's seeded row): a `local` credential, nothing to type. */
export async function connectLocal(input: {
  connectionId: string;
  brand: ProviderBrand;
  label: string;
  baseUrl?: string;
}): Promise<ConnectOutcome> {
  const test = await testConnection({
    draft: {
      brand: input.brand,
      kind: 'local',
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    },
  });
  if (!test.ok) return test;
  await addCredential({ connectionId: input.connectionId, kind: 'local', label: input.label });
  return test;
}

/**
 * "Other": a hand-added endpoint (`addConnection({ kind: 'custom' | 'local' })`) and its
 * credential: the key when one was typed, else `none` (custom) or `local`.
 */
export async function addEndpoint(input: {
  kind: 'custom' | 'local';
  name: string;
  baseUrl: string;
  key?: string;
  label: string;
}): Promise<{ id: string; outcome: ConnectOutcome }> {
  const provider = await addConnection({
    kind: input.kind,
    name: input.name,
    baseUrl: input.baseUrl,
  });
  if (input.key) {
    const outcome = await connectWithKey({
      connectionId: provider.id,
      brand: 'custom',
      key: input.key,
      label: input.label,
      baseUrl: input.baseUrl,
    });
    return { id: provider.id, outcome };
  }
  const kind = input.kind === 'local' ? 'local' : 'none';
  const test = await testConnection({
    draft: { brand: 'custom', kind, baseUrl: input.baseUrl },
  });
  if (test.ok) await addCredential({ connectionId: provider.id, kind, label: input.label });
  return { id: provider.id, outcome: test };
}
