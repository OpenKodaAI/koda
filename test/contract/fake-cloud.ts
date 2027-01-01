import { expect } from 'vitest';
import { ANTHROPIC_LIST } from '../fake-provider-http';
import { keyForm } from './key-form';
import { preparePolicyVault } from './m3-policy';
import type { ContractBackend } from './transport';

const slug = 'claude-haiku-5-5';
const listing = {
  status: 200,
  json: {
    ...ANTHROPIC_LIST,
    data: ANTHROPIC_LIST.data.map((row) => ({ ...row, id: slug })),
    first_id: slug,
    last_id: slug,
  },
};

/** L21 §5.3. Both transports connect through Secure Forms. Only the CLI uses the loopback server. */
export async function connectFakeCloud(
  { client, provider }: Pick<ContractBackend, 'client' | 'provider'>,
  brand: 'openrouter' | 'anthropic',
) {
  await preparePolicyVault(client);
  const connection = (await client.providers.list({})).find((row) => row.brand === brand);
  if (!connection) throw new Error('missing seeded cloud connection');
  const connectionId = connection.id;
  // The real Core refreshes the model list after a price change. Install the rule before
  // connecting so the initial model sync sees the same price on both transports.
  const price =
    brand === 'anthropic'
      ? (
          await client.providers.setPriceOverride({
            catalogueKey: 'anthropic/' + slug,
            rule: { currency: 'USD', base: { input: 2_000_000, output: 7_000_000 } },
          })
        ).value
      : null;
  // A key save triggers a probe followed by the first sync. Use a slug shared by the
  // bundled catalogue and the mock, so both legs can apply the same price override.
  if (brand === 'anthropic') provider?.script('GET', '/v1/models', listing, listing);
  const { value: credential } = await client.providers.addCredential({
    connectionId,
    kind: 'api-key',
    label: 'Contract fixture',
    secretFormId: await keyForm(client, ['fixture', brand, connectionId].join('-')),
  });
  await expect
    .poll(async () => (await client.providers.models({ connectionId })).length, { timeout: 10_000 })
    .toBeGreaterThan(0);
  const models = await client.providers.models({ connectionId });
  const model = brand === 'anthropic' ? models.find((row) => row.slug === slug) : models[0];
  if (!model) throw new Error('the fixture provider listed no matching model');
  const modelId = model.id;
  await client.providers.setModelEnabled({ modelId, enabled: true });
  const profile = await client.providers.profile({ modelId });
  if (price) expect(profile.price?.base).toEqual({ input: 2_000_000, output: 7_000_000 });
  else expect(profile.price).toBeNull();
  return { providerId: connectionId, modelId, credentialId: credential.id, price };
}
