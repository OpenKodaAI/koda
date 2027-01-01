import type { ProviderBrand } from '@/domain';
import {
  addEndpoint,
  connectLocal,
  connectWithKey,
  readQuery,
  toProviderView,
  type ConnectOutcome,
  type OutputOf,
} from '@/services';

/** What a try reported: how it went and, when connected, how many models the provider lists. */
export interface TestOutcome {
  /**
   * `invalid`: the provider refused the key. `error`: no answer (network, timeout).
   * `not_running`: no local server.
   */
  status: 'ok' | 'invalid' | 'error' | 'not_running';
  models?: number;
  /** The connection that was made for an address. */
  id?: string;
}

/**
 * What a pasted key, an address or a server of this computer becomes (L26 §5.9). A key goes through the Secure Form, `providers.test` runs on
 * the draft, and an `ok` is claimed by `providers.addCredential` on the brand's seeded row (R101;
 * never `addConnection`, which would fail `provider.name_taken`). An address and a local server
 * that is not Ollama become a connection of their own. A key is a parameter of its call only.
 */

export type LocalServer = OutputOf<'providers.discoverLocal'>['value']['found'][number];

/** The provider refused the key: `invalid`. Anything else that failed: `error` (Retry). */
const AUTH_CODES = new Set(['provider.auth_failed', 'provider.billing', 'secret.not_found']);

function outcomeOf(result: ConnectOutcome): TestOutcome {
  if (result.ok) return { status: 'ok', models: result.models };
  return { status: AUTH_CODES.has(result.code) ? 'invalid' : 'error' };
}

const failed = (): TestOutcome => ({ status: 'error' });

async function seededRow(brand: ProviderBrand) {
  const rows = await readQuery('providers.list', {});
  const row = rows.find((item) => item.brand === brand && !item.removable);
  return row ? toProviderView(row) : undefined;
}

export async function connectKey(input: {
  brand: ProviderBrand;
  key: string;
  /** The credential label ("API key"), translated by the caller. */
  label: string;
}): Promise<TestOutcome> {
  try {
    const row = await seededRow(input.brand);
    if (!row) return failed();
    return outcomeOf(await connectWithKey({ ...input, connectionId: row.id }));
  } catch {
    return failed();
  }
}

export async function connectAddress(input: {
  baseUrl: string;
  key: string;
  label: string;
  /** What the connection is called, before its host. */
  name: string;
}): Promise<TestOutcome> {
  try {
    const { id, outcome } = await addEndpoint({
      kind: 'custom',
      name: `${input.name} · ${new URL(input.baseUrl).host}`,
      baseUrl: input.baseUrl,
      label: input.label,
      ...(input.key ? { key: input.key } : {}),
    });
    return { ...outcomeOf(outcome), id };
  } catch {
    return failed();
  }
}

export async function connectServer(input: {
  server: LocalServer;
  label: string;
  name: string;
}): Promise<TestOutcome> {
  const { baseUrl, brand, models } = input.server;
  try {
    if (brand !== 'ollama') {
      const { outcome } = await addEndpoint({
        kind: 'local',
        name: `${input.name} · ${new URL(baseUrl).host}`,
        baseUrl,
        label: input.label,
      });
      return outcomeOf(outcome);
    }
    const row = await seededRow('ollama');
    if (!row) return failed();
    if (row.status !== 'disconnected') return { status: 'ok', models };
    const result = await connectLocal({
      connectionId: row.id,
      brand,
      label: input.label,
      baseUrl,
    });
    return result.ok ? { status: 'ok', models } : outcomeOf(result);
  } catch {
    return failed();
  }
}
