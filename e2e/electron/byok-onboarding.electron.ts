import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { expectProviderAuth, test } from './desktop';
import {
  defaultRoutes,
  type FakeProviderServer,
  type FakeRoute,
} from '../../test/fake-provider-http';
import { mainWindow, rpc } from './launch';

/**
 * M2 exit gate "BYOK works on its own" through onboarding (ADR 0003 rule 4; L26 §5.9; L04 §5.4,
 * §5.8): a fresh data dir, the test build pointing every brand at the fake provider server, and the
 * real renderer's onboarding: a refused key and an unanswered test first (L26 AC 10), then an OpenAI key typed on "Connect a model" is tested and connected, its
 * catalogue models sync, the first flagship becomes `defaults.chat`, and the starter team is
 * created on that model with `modelStatus: 'ok'`. No CLI or subscription path is touched. Main's
 * test-build RPC port only sets up the vault (no keychain on the CI display) and reads state back.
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

interface Agent {
  id: string;
  name: string;
  providerId: string | null;
  modelId: string | null;
  modelStatus: string;
}

let app: ElectronApplication;
let page: Page;
let server: FakeProviderServer;
test.beforeEach(async ({ desktop }) => {
  server = await desktop.provider([KNOWN_OPENAI, ...defaultRoutes]);
  app = await desktop.launch({ provider: server });
  page = await mainWindow(app);
});

test('L26 AC 10 and BYOK through onboarding: refusals, then key, sync, chat default, starter team on that model', async ({
  desktop,
}) => {
  test.setTimeout(120_000);
  const key = desktop.providerKey('sk-proj-');
  // Harness only: with no keychain on the test display, the passphrase card would come first.
  const vault = await rpc<{ state: string }>(app, 'vault.status');
  if (vault.state !== 'unlocked') {
    await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  }
  await expect.poll(() => page.url(), { timeout: 15_000 }).toMatch(/#\/welcome/);
  await page.getByRole('button', { name: 'Get started' }).click();

  // L26 AC 10 on the real Core: a 401 shows the key as invalid; no answer shows a connection error
  // with Retry (the test timeout is lowered to its 5 s minimum to keep the case short). Neither
  // stores anything.
  await rpc(app, 'settings.set', { key: 'providers.testTimeoutSeconds', value: 5 });
  server.script('GET', '/v1/models', {
    status: 401,
    json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } },
  });
  await page.getByRole('button', { name: 'Anthropic' }).click();
  const refusedKey = desktop.providerKey('sk-ant-');
  await page.getByLabel('Anthropic API key').fill(refusedKey);
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByText("That key doesn't look right. Check it and try again.")).toBeVisible({
    timeout: 20_000,
  });
  server.script('GET', '/v1beta/models', { hang: true });
  await page.getByRole('button', { name: 'Google' }).click();
  const timedOutKey = desktop.providerKey('AIza');
  await page.getByLabel('Google API key').fill(timedOutKey);
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(
    page.getByText("Couldn't reach Google. Check your connection and try again."),
  ).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  const refused = await rpc<{ brand: string; credentials: unknown[] }[]>(app, 'providers.list');
  expect(refused.flatMap((p) => p.credentials)).toEqual([]);

  // Step 2: OpenAI, the key, Test (Secure Form → draft test → addCredential on the seeded row).
  await page.getByRole('button', { name: 'OpenAI' }).click();
  await page.getByLabel('OpenAI API key').fill(key);
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByText('Connected · 2 models')).toBeVisible({ timeout: 20_000 });

  // The first connect enabled the catalogue models and made the flagship the chat default.
  const openai = (await rpc<{ id: string; brand: string; status: string }[]>(app, 'providers.list'))
    .filter((p) => p.brand === 'openai')
    .at(0);
  if (!openai) throw new Error('no openai row');
  await expect
    .poll(async () => (await rpc<{ chat: string | null }>(app, 'providers.defaults')).chat, {
      timeout: 20_000,
    })
    .toBe(`${openai.id}:gpt-5.5`);

  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'Continue with 3 teammates' }).click();
  await page.getByRole('button', { name: 'Open Koda' }).click();
  await expect.poll(() => page.url(), { timeout: 15_000 }).not.toMatch(/#\/welcome/);

  // The starter team runs on the chat default, and every member's model is usable.
  const agents = (await rpc<{ items: Agent[] }>(app, 'agents.list', {})).items;
  expect(agents.length).toBeGreaterThanOrEqual(3);
  for (const agent of agents) {
    expect(agent, agent.name).toMatchObject({
      providerId: openai.id,
      modelId: `${openai.id}:gpt-5.5`,
      modelStatus: 'ok',
    });
  }

  // No CLI or subscription credential exists, and the key never sits in clear in the data dir.
  const rows = await rpc<{ credentials: { kind: string }[] }[]>(app, 'providers.list');
  expect(rows.flatMap((p) => p.credentials.map((c) => c.kind))).toEqual(['api-key']);
  expectProviderAuth(server, {
    authorization: [key],
    'x-api-key': [refusedKey],
    'x-goog-api-key': [timedOutKey],
  });
  await desktop.captureRenderer(page);
});
