import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGS, type ContractBackend } from './transport';

/**
 * Shape cases for the catalogue procedures of package A (L04 §3, L28 §5.4): `providers.catalogue`,
 * `profile`, `resolveEffort`, `setModelOverride`, `setPriceOverride`, `refreshCatalogue`. Every call
 * goes through the validating client, so inputs and outputs are parsed with the real schemas.
 * Nothing here reaches models.dev: the mock has no network, and the real leg's test build sends
 * the catalogue fetch to the fake provider server (`KODA_TEST_PROVIDER_BASE`), whose `api.json`
 * is an empty, valid catalogue.
 */

const UNKNOWN_MODEL = 'prv_01JM0CK0000000000000000099:no-such-model';
// In the bundled catalogue and in the mock's fixture catalogue alike.
const KEY = 'anthropic/claude-haiku-5-5';

const codeOf = (error: unknown) => (error as { code?: string }).code ?? 'unknown';

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`catalogue procedures on the ${leg.name} Core (L04 §3)`, () => {
    let backend: ContractBackend | undefined;
    const ready = (): ContractBackend => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend;
    };
    beforeAll(async () => {
      backend = await leg.factory('empty');
    }, 30_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('providers.catalogue lists model views, none of them enabled (L04 AC 37)', async () => {
      const views = await ready().client.providers.catalogue({ brand: 'anthropic' });
      expect(views.every((view) => !view.enabled)).toBe(true);
    });

    it('providers.profile answers provider.model_not_found for an unknown model', async () => {
      const outcome = await ready()
        .client.providers.profile({ modelId: UNKNOWN_MODEL })
        .then(() => 'ok', codeOf);
      expect(outcome).toBe('provider.model_not_found');
    });

    it('providers.resolveEffort answers without errors for any model id', async () => {
      const answer = await ready().client.providers.resolveEffort({
        modelId: UNKNOWN_MODEL,
        effort: 'high',
      });
      expect(answer).toEqual({ effective: null, adjusted: false });
    });

    it('providers.setModelOverride stores a valid patch and rejects an invalid one', async () => {
      const { client } = ready();
      const set = await client.providers.setModelOverride({
        catalogueKey: KEY,
        patch: { contextWindow: 150_000 },
      });
      expect(set.value.contextWindow).toBe(150_000);
      expect(set.changeSeq).toBeGreaterThan(0);
      const bad = await client.providers
        .setModelOverride({ catalogueKey: KEY, patch: { efforts: ['high'], defaultEffort: 'low' } })
        .then(() => 'ok', codeOf);
      expect(bad).toBe('provider.override_invalid');
      await client.providers.setModelOverride({ catalogueKey: KEY, patch: {} });
    });

    it('providers.setModelOverride and setPriceOverride refuse a key the catalogue does not know', async () => {
      const { client } = ready();
      const unknown = 'anthropic/no-such-model';
      expect(
        await client.providers
          .setModelOverride({ catalogueKey: unknown, patch: { contextWindow: 1_000 } })
          .then(() => 'ok', codeOf),
      ).toBe('provider.override_invalid');
      const rule = { base: { input: 1, output: 1 }, currency: 'USD' as const };
      expect(
        await client.providers
          .setPriceOverride({ catalogueKey: unknown, rule })
          .then(() => 'ok', codeOf),
      ).toBe('provider.override_invalid');
    });

    it('providers.setPriceOverride appends a new version; the same rule again is not one (L04 §2.5)', async () => {
      const { client } = ready();
      const rule = { base: { input: 1_000_000, output: 5_000_000 }, currency: 'USD' as const };
      const first = await client.providers.setPriceOverride({ catalogueKey: KEY, rule });
      const again = await client.providers.setPriceOverride({ catalogueKey: KEY, rule });
      expect(again.value).toEqual(first.value);
      const other = { base: { input: 2_000_000, output: 6_000_000 }, currency: 'USD' as const };
      const second = await client.providers.setPriceOverride({ catalogueKey: KEY, rule: other });
      expect(second.value.version).toBe(first.value.version + 1);
      expect(second.value.id).not.toBe(first.value.id);
      // Taken back once, and a second time nothing is left to take back.
      const back = await client.providers.setPriceOverride({ catalogueKey: KEY, rule: null });
      expect(back.value.version).toBe(second.value.version + 1);
      const twice = await client.providers.setPriceOverride({ catalogueKey: KEY, rule: null });
      expect(twice.value).toEqual(back.value);
    });

    it('providers.refreshCatalogue answers counts or a provider.* code', async () => {
      const outcome = await ready()
        .client.providers.refreshCatalogue({})
        .then((result) => (result.value.changedModels >= 0 ? 'ok' : 'bad'), codeOf);
      expect(outcome === 'ok' || outcome.startsWith('provider.')).toBe(true);
    });

    it('providers.refreshCatalogue preserves the snapshot when nothing changes (L04 §5.1, §5.3)', async () => {
      const { provider, client } = ready();
      if (leg.name === 'mock') {
        const before = await client.providers.catalogue({ brand: 'anthropic' });
        expect((await client.providers.refreshCatalogue({})).value).toEqual({
          changedModels: 0,
          newPriceVersions: 0,
        });
        expect(await client.providers.catalogue({ brand: 'anthropic' })).toEqual(before);
        return;
      }
      if (!provider) throw new Error('missing fake provider');
      const fetches = () => provider.requests.filter((r) => r.path.startsWith('/api.json'));
      const before = fetches().length;
      // The fake server's default `api.json` is `{}`: refused, the current snapshot stays.
      expect(await client.providers.refreshCatalogue({}).then(() => 'ok', codeOf)).toBe(
        'provider.catalogue_invalid',
      );
      provider.script('GET', '/api.json', { status: 304 });
      const unchanged = await client.providers.refreshCatalogue({});
      expect(unchanged.value.changedModels).toBe(0);
      expect(fetches().length).toBe(before + 2);
      // A catalogue fetch carries no credential.
      expect(fetches().every((r) => r.headers['authorization'] === undefined)).toBe(true);
      expect(await client.providers.catalogue({ brand: 'anthropic' })).not.toEqual([]);
    });
  });
}
