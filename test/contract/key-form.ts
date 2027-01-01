import type { KodaClient } from '@koda/contracts/rpc';

export async function keyForm(client: KodaClient, value: string): Promise<string> {
  const form = await client.secrets.createForm({
    purposeKey: 'providers.add.title',
    fields: [{ name: 'key', label: 'Key', kind: 'secret', required: true, secretKind: 'api-key' }],
    target: { kind: 'provider-credential' },
  });
  await client.secrets.submitRequested({ requestId: form.value.requestId, value });
  return form.value.requestId;
}
