import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keyForm } from './key-form';
import { providerRegistration } from './m6-runtimes';
import type { KodaClient } from '@koda/contracts/rpc';
import { LEGS, type ContractBackend } from './transport';

/**
 * Package B's procedures (L04 §3; M2 breakdown §3 "B.") as shape cases (L28 §5.4): every call
 * goes through the validating client, so inputs and outputs are parsed with the real schemas.
 * On the real leg the spawned test build reaches the fake provider server for every brand
 * (`KODA_TEST_PROVIDER_BASE`); its network cases with fixed answers (401/200, sync, the one-token
 * ledger row) are in `providers-network.contract.ts`.
 */

const KEY = 'sk-proj-CONTRACTCANARY-0123456789abcdef';
const SEEDED = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'openrouter',
  'mistral',
  'deepseek',
  'ollama',
  'copilot',
  'kimi',
  'minimax',
  'qwen',
  'opencode',
];

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
}

for (const leg of LEGS) {
  describe.runIf(leg.enabled)(`providers (package B) — ${leg.name} leg`, () => {
    let backend: ContractBackend | undefined;
    let client: KodaClient;

    beforeAll(async () => {
      backend = await leg.factory('empty');
      client = backend.client;
      await client.vault.setup({
        method: 'passphrase',
        passphrase: 'correct horse battery staple',
      });
    }, 60_000);
    afterAll(() => backend?.close());

    it('L04 §2.1: a CLI-only brand cannot be added as an API connection', async () => {
      expect(
        await codeOf(
          client.providers.addConnection({ kind: 'catalog', brand: 'copilot', name: 'New API' }),
        ),
      ).toBe('rpc.invalid_input');
    });

    it('lists the seeded brand rows', async () => {
      const list = await client.providers.list({});
      expect(list.map((p) => p.brand)).toEqual(SEEDED);
      expect(list.every((p) => !p.removable && p.credentials.length === 0)).toBe(true);
    });

    it('saves a key through the Secure Form and answers only its mask', async () => {
      const openai = (await client.providers.list({})).find((p) => p.brand === 'openai');
      if (!openai) throw new Error('no openai row');
      const draft = await client.providers.test({
        draft: { brand: 'openai', kind: 'api-key', secretFormId: await keyForm(client, KEY) },
      });
      expect(typeof draft.value.ok).toBe('boolean');
      const saved = await client.providers.addCredential({
        connectionId: openai.id,
        kind: 'api-key',
        label: 'Work',
        secretFormId: await keyForm(client, KEY),
      });
      expect(saved.value).toMatchObject({ isDefault: true, masked: 'sk-proj-…cdef' });
      const tested = await client.providers.test({ credentialId: saved.value.id });
      expect(typeof tested.value.ok).toBe('boolean');
      const updated = await client.providers.updateCredential({
        id: saved.value.id,
        label: 'Work key',
        rotateOnLimit: true,
      });
      expect(updated.value).toMatchObject({ label: 'Work key', rotateOnLimit: true });
      const list = await client.providers.list({});
      expect(list.find((p) => p.id === openai.id)?.maskedKey).toBe('sk-proj-…cdef');
      // The key travels once, as `submitRequested`'s input; no output carries it.
      const outputs = backend?.calls.map((c) => c.output);
      expect(JSON.stringify([saved, tested, updated, list, outputs])).not.toContain(KEY);
      const removed = await client.providers.removeCredential({ id: saved.value.id });
      expect(removed.value).toEqual({ ok: true, unpinnedAgents: [] });
    });

    it('L05 AC 17: Providers requires a reviewed ACP definition and keeps registration separate from trust', async () => {
      await providerRegistration(client, leg.name === 'real');
    });

    it('rejects unavailable subscriptions, removal of built-in brands and unsupported pulls', async () => {
      const list = await client.providers.list({});
      const id = (brand: string) => list.find((p) => p.brand === brand)?.id ?? '';
      expect(
        await codeOf(
          client.providers.addCredential({
            connectionId: id('deepseek'),
            kind: 'cli',
            label: 'Sub',
          }),
        ),
      ).toBe('provider.subscription_unsupported');
      expect(await codeOf(client.providers.removeConnection({ id: id('openai') }))).toBe(
        'provider.not_removable',
      );
      expect(
        await codeOf(client.providers.pullModel({ connectionId: id('openai'), slug: 'x' })),
      ).toBe('provider.not_local');
      expect(
        await codeOf(
          client.providers.addConnection({
            kind: 'custom',
            name: 'Metadata',
            baseUrl: 'http://169.254.169.254',
          }),
        ),
      ).toBe('provider.invalid_url');
      const pub = await client.providers.addConnection({
        kind: 'custom',
        name: 'Public',
        baseUrl: 'http://api.example.com/v1',
      });
      expect(
        await codeOf(
          client.providers.addCredential({
            connectionId: pub.value.id,
            kind: 'api-key',
            label: 'K',
            secretFormId: await keyForm(client, KEY),
          }),
        ),
      ).toBe('provider.insecure_url');
      expect((await client.providers.removeConnection({ id: pub.value.id })).value.ok).toBe(true);
      expect(
        await codeOf(
          client.providers.setModelEnabled({ modelId: `${id('openai')}:nope`, enabled: true }),
        ),
      ).toBe('provider.model_not_found');
    });

    it('answers discovery, models and usage with their shapes', async () => {
      const openrouter = (await client.providers.list({})).find((p) => p.brand === 'openrouter');
      const found = await client.providers.discoverLocal({});
      expect(Array.isArray(found.value.found)).toBe(true);
      // The system test after the key save passed, so openai's first sync ran (L04 §4.1, §5.4
      // "on connect"; in the background on the real leg). The real leg's listing is the fake
      // server's two models; the mock's is its catalogue fixture for the brand.
      const catalogue = (await client.providers.catalogue({ brand: 'openai' })).map((m) => m.slug);
      const expected = leg.name === 'real' ? ['fake-model', 'fake-model-mini'] : catalogue.sort();
      await expect
        .poll(async () => (await client.providers.models({})).map((m) => m.slug).sort())
        .toEqual(expected);
      const usage = await client.providers.refreshUsage({ connectionId: openrouter?.id ?? '' });
      expect(usage.value).toEqual([]);
      const pull = (async () => {
        const stream = await client.providers.pullProgress({
          jobId: 'job_01JF0000000000000000000099',
        });
        await stream.next();
      })();
      expect(await codeOf(pull)).toBe('rpc.not_found');
    });

    it('behaviour (M2 breakdown R-a): a 401 marks the key error; sync and setDefault are idempotent', async () => {
      const mistral = (await client.providers.list({})).find((p) => p.brand === 'mistral');
      if (!mistral) throw new Error('no mistral row');
      // The mock scripts outcomes by the key's text (`/invalid/` is a 401); the fake server
      // answers whatever the next scripted reply says, once the save's own system test is done.
      const key = leg.name === 'mock' ? 'sk-mistral-invalid-0123456789abcdef' : KEY;
      const saved = await client.providers.addCredential({
        connectionId: mistral.id,
        kind: 'api-key',
        label: 'Work',
        secretFormId: await keyForm(client, key),
      });
      const credential = async () =>
        (await client.providers.list({}))
          .find((p) => p.id === mistral.id)
          ?.credentials.find((c) => c.id === saved.value.id);
      await expect.poll(async () => (await credential())?.status).not.toBe('untested');
      if (leg.name === 'real') {
        // Synced once; the second sync below must change nothing.
        await expect
          .poll(async () => (await client.providers.models({ connectionId: mistral.id })).length)
          .toBeGreaterThan(0);
      }
      const before = await client.providers.models({ connectionId: mistral.id });
      if (leg.name === 'real') {
        const again = await client.providers.syncModels({ connectionId: mistral.id });
        expect(again.value).toEqual({ added: 0, removed: 0, updated: 0 });
        expect(await client.providers.models({ connectionId: mistral.id })).toEqual(before);
        backend?.provider?.script('GET', '/v1/models', {
          status: 401,
          json: { error: { message: 'invalid api key' } },
        });
      }
      const denied = await client.providers.test({ credentialId: saved.value.id });
      expect(denied.value).toMatchObject({ ok: false, error: { code: 'provider.auth_failed' } });
      expect(await credential()).toMatchObject({ status: 'error' });
      expect((await client.providers.list({})).find((p) => p.id === mistral.id)?.status).toBe(
        'error',
      );
      // setDefault twice on a usable model (a working openai key) gives the same defaults.
      const openai = (await client.providers.list({})).find((p) => p.brand === 'openai');
      if (!openai) throw new Error('no openai row');
      const good = await client.providers.addCredential({
        connectionId: openai.id,
        kind: 'api-key',
        label: 'Work',
        secretFormId: await keyForm(client, KEY),
      });
      await expect
        .poll(async () => (await client.providers.list({})).find((p) => p.id === openai.id)?.status)
        .toBe('connected');
      // The real leg's listing is not in the catalogue, so nothing is on until it is turned on.
      const [listed] = await client.providers.models({ connectionId: openai.id });
      if (!listed) throw new Error('no openai model');
      const model = (await client.providers.setModelEnabled({ modelId: listed.id, enabled: true }))
        .value;
      const first = await client.providers.setDefault({ role: 'title', modelId: model.id });
      const second = await client.providers.setDefault({ role: 'title', modelId: model.id });
      expect(second.value).toEqual(first.value);
      expect(second.value.title).toBe(model.id);
      await client.providers.setDefault({ role: 'title', modelId: null });
      expect((await client.providers.removeCredential({ id: good.value.id })).value.ok).toBe(true);
      expect((await client.providers.removeCredential({ id: saved.value.id })).value.ok).toBe(true);
    });
  });
}
