import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { expectProviderAuth, test } from './desktop';
import {
  defaultRoutes,
  type FakeProviderServer,
  type FakeRoute,
} from '../../test/fake-provider-http';
import { mainWindow, rpc } from './launch';

/**
 * M2 exit gate "BYOK works on its own" (M2 breakdown §4; L04 §5.2–§5.5, §5.8): in the packaged
 * test build, with `KODA_TEST_PROVIDER_BASE` pointing every brand at the fake provider server, a
 * key typed on the providers screen goes through the Secure Form, is tested, its models sync and
 * one becomes the chat default; an OpenAI-compatible endpoint added from "Add provider", whose
 * `/models` later disappears, is tested with one generation that writes exactly one ledger row.
 * The clicks and keystrokes go through the real renderer. Main's test-build RPC port
 * (`src/main/test-rpc.ts`) is kept only for what has no screen here: setting up the vault and
 * reading back what the Core stored.
 */

/** Two current OpenAI models of the bundled catalogue, so the first sync enables them (§5.4). */
const KNOWN_OPENAI: FakeRoute = (r) =>
  r.method === 'GET' && r.path.split('?')[0] === '/v1/models'
    ? {
        status: 200,
        json: {
          object: 'list',
          data: [
            { id: 'gpt-5.5', object: 'model', created: 0, owned_by: 'openai' },
            { id: 'gpt-5.4-mini', object: 'model', created: 0, owned_by: 'openai' },
          ],
        },
      }
    : undefined;

interface Provider {
  id: string;
  brand: string;
  name: string;
  status: string;
  maskedKey?: string;
  baseUrl?: string;
  credentials: { id: string; isDefault: boolean }[];
}
interface Model {
  id: string;
  slug: string;
  name: string;
  enabled: boolean;
}

let app: ElectronApplication;
let page: Page;
let server: FakeProviderServer;
async function provider(brand: string, name?: string): Promise<Provider> {
  const found = (await rpc<Provider[]>(app, 'providers.list')).find(
    (p) => p.brand === brand && (name === undefined || p.name === name),
  );
  if (!found) throw new Error(`no ${brand} row`);
  return found;
}

/** Opens the providers screen on its Providers tab (a fresh workspace first lands on /welcome). */
async function openProviders(): Promise<void> {
  await page.evaluate(() => {
    window.location.hash = '#/providers';
  });
  await expect(page.getByRole('button', { name: 'Add provider' })).toBeVisible({
    timeout: 15_000,
  });
}

test.beforeEach(async ({ desktop }) => {
  server = await desktop.provider([KNOWN_OPENAI, ...defaultRoutes]);
  app = await desktop.launch({ provider: server });
  page = await mainWindow(app);
});

test('BYOK works on its own: key, test, sync, chat default, one ledger row', async ({
  desktop,
}) => {
  test.setTimeout(120_000);
  const key = desktop.providerKey('sk-proj-');
  // Harness only: the vault is set up by onboarding, which this case does not walk through.
  const vault = await rpc<{ state: string }>(app, 'vault.status');
  if (vault.state !== 'unlocked') {
    await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  }
  // A fresh workspace opens onboarding (L26 §9) once; go to the providers screen after it.
  await expect.poll(() => page.url(), { timeout: 15_000 }).toMatch(/#\/welcome/);
  await openProviders();

  // OpenAI's seeded row → "Connect" → the key (Secure Form), its draft test, then the saved
  // credential (L04 §5.2, §5.5). The Core tests it again, syncs and fills the defaults (§5.4).
  await page.getByRole('button', { name: 'Connect · OpenAI' }).click();
  await page.getByPlaceholder('Paste your OpenAI API key').fill(key);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('OpenAI connected')).toBeVisible({ timeout: 20_000 });

  await expect
    .poll(async () => (await provider('openai')).status, { timeout: 20_000 })
    .toBe('connected');
  const openai = await provider('openai');
  expect(openai.maskedKey === 'sk-proj-…' + key.slice(-4)).toBe(true);
  await expect
    .poll(
      async () =>
        (await rpc<Model[]>(app, 'providers.models', { connectionId: openai.id }))
          .filter((m) => m.enabled)
          .map((m) => m.slug)
          .sort(),
      { timeout: 20_000 },
    )
    .toEqual(['gpt-5.4-mini', 'gpt-5.5']);
  const models = await rpc<Model[]>(app, 'providers.models', { connectionId: openai.id });
  const chat = models.find((m) => m.slug === 'gpt-5.5');
  if (!chat) throw new Error('gpt-5.5 not listed');

  // The first connected provider's flagship becomes the chat default, shown on the Defaults tab.
  await expect
    .poll(async () => (await rpc<{ chat: string | null }>(app, 'providers.defaults')).chat, {
      timeout: 20_000,
    })
    .toBe(chat.id);
  await page.getByRole('tab', { name: /^Defaults/ }).click();
  await expect(page.getByRole('combobox', { name: 'Model for Chat' })).toContainText(chat.name);
  await page.getByRole('tab', { name: /^Providers/ }).click();

  // "Add provider" → OpenAI-compatible endpoint: name, key and URL, tested before it is stored.
  await page.getByRole('button', { name: 'Add provider' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'OpenAI-compatible endpoint' }).click();
  await dialog.getByLabel('Name').fill('Fake custom');
  const customKey = desktop.providerKey('sk-');
  await dialog.getByPlaceholder('Paste a new key').fill(customKey);
  await dialog.getByPlaceholder('https://llm.acme.dev/v1').fill(`${server.url}/v1`);
  await dialog.getByRole('button', { name: 'Test and add' }).click();
  await expect(dialog.getByText('Fake custom is ready')).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();

  // Its models are not in the catalogue, so none is on: turn the first one on by hand.
  const custom = await provider('custom', 'Fake custom');
  const credential = custom.credentials.find((c) => c.isDefault);
  if (!credential) throw new Error('the custom endpoint has no default credential');
  await expect
    .poll(
      async () => (await rpc<Model[]>(app, 'providers.models', { connectionId: custom.id })).length,
      { timeout: 20_000 },
    )
    .toBeGreaterThan(0);
  const [first] = await rpc<Model[]>(app, 'providers.models', { connectionId: custom.id });
  if (!first) throw new Error('the custom endpoint listed nothing');
  await page.getByRole('switch', { name: `Enable ${first.name}` }).click();
  await expect
    .poll(
      async () =>
        (await rpc<Model[]>(app, 'providers.models', { connectionId: custom.id })).find(
          (m) => m.id === first.id,
        )?.enabled,
    )
    .toBe(true);

  // The endpoint loses `/models`: "Test connection" then spends one token (§5.5), the only M2
  // path that does, and it writes exactly one ledger row.
  const baseUrl = page.getByLabel('Base URL');
  await baseUrl.fill(`${server.url}/nolist/v1`);
  await baseUrl.blur();
  await expect
    .poll(async () => (await provider('custom', 'Fake custom')).baseUrl)
    .toBe(`${server.url}/nolist/v1`);
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText(/^Connected · \d+ ms$/)).toBeVisible({ timeout: 20_000 });

  const db = new Database(join(desktop.dataDir, 'koda.db'), { readonly: true });
  try {
    const rows = db
      .prepare(
        `select purpose, source, provider_id, credential_id, model_id, calls, cost_micro from usage_events`,
      )
      .all();
    expect(rows).toEqual([
      {
        purpose: 'connection-test',
        source: 'api',
        provider_id: custom.id,
        credential_id: credential.id,
        model_id: first.id,
        calls: 1,
        // fake-model has no catalogue price: unknown, never 0 (L21 §5.2).
        cost_micro: null,
      },
    ]);
  } finally {
    db.close();
  }

  expectProviderAuth(server, { authorization: [key, customKey] });
  await desktop.captureRenderer(page);
});
