import type { ProviderBrand } from '@/domain';
import {
  addEndpoint,
  connectLocal,
  connectWithKey,
  providerCommands,
  readQuery,
  toProviderView,
  type ConnectOutcome,
} from '@/services';
import type { ProviderChoice, TestOutcome } from './onboarding-reducer';

/**
 * Step 2's "Test" (L26 §5.9): the key goes through the Secure Form, `providers.test` runs on the
 * draft, and an `ok` is claimed by `providers.addCredential` on the brand's seeded row (R101; never
 * `addConnection`, which would fail `provider.name_taken`). Ollama is found with
 * `providers.discoverLocal`; "Other" adds a custom connection. The key is a parameter of this
 * call only.
 */

/** The provider refused the key: `invalid`. Anything else that failed: `error` (Retry). */
const AUTH_CODES = new Set(['provider.auth_failed', 'provider.billing', 'secret.not_found']);

function outcomeOf(result: ConnectOutcome): TestOutcome {
  if (result.ok) return { status: 'ok', models: result.models };
  return { status: AUTH_CODES.has(result.code) ? 'invalid' : 'error' };
}

async function seededRow(brand: ProviderBrand) {
  const rows = await readQuery('providers.list', {});
  const row = rows.find((item) => item.brand === brand && !item.removable);
  return row ? toProviderView(row) : undefined;
}

export async function testAndConnect(input: {
  provider: ProviderChoice;
  key: string;
  baseUrl: string;
  /** The credential label ("API key"), translated by the caller. */
  label: string;
  /** "Other"'s connection name. */
  otherName: string;
}): Promise<TestOutcome> {
  try {
    if (input.provider === 'copilot') return { status: 'error' };
    if (input.provider === 'other') {
      const baseUrl = input.baseUrl.trim();
      const { outcome } = await addEndpoint({
        kind: 'custom',
        name: `${input.otherName} · ${new URL(baseUrl).host}`,
        baseUrl,
        label: input.label,
        ...(input.key ? { key: input.key } : {}),
      });
      return outcomeOf(outcome);
    }
    const row = await seededRow(input.provider);
    if (!row) return { status: 'error' };
    if (input.provider === 'ollama') {
      const found = (await providerCommands.discoverLocal()).find(
        (server) => server.brand === 'ollama',
      );
      if (!found) return { status: 'not_running' };
      if (row.status !== 'disconnected') return { status: 'ok', models: found.models };
      const result = await connectLocal({
        connectionId: row.id,
        brand: 'ollama',
        label: input.label,
        baseUrl: found.baseUrl,
      });
      return result.ok ? { status: 'ok', models: found.models } : outcomeOf(result);
    }
    return outcomeOf(
      await connectWithKey({
        connectionId: row.id,
        brand: input.provider,
        key: input.key,
        label: input.label,
      }),
    );
  } catch {
    return { status: 'error' };
  }
}
