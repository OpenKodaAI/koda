import { expect } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../fake-provider-http';
import { desktopFixture, type Desktop } from '../../src/core/api/compose/m4-fixture';

export const device = 'device:dev_01JF0000000000000000000000';
export const vision = 'gpt-5.5';
const slug = 'gpt-5.4-mini';
export const transcript = 'The violet glacier is 82 metres deep.';
export const desktop = desktopFixture(
  () =>
    startFakeProviderServer([
      (req) => {
        if (req.path === '/v1/models')
          return {
            status: 200,
            json: {
              object: 'list',
              data: [slug, vision].map((id) => ({
                id,
                object: 'model',
                created: 0,
                owned_by: 'fake',
              })),
            },
          };
        if (req.path === '/v1/audio/transcriptions')
          return { status: 200, json: { text: transcript, language: 'english', duration: 1 } };
      },
      ...defaultRoutes,
    ]),
  device,
);

export async function connect(t: Desktop) {
  const { providers } = t.client;
  const cloud = (await providers.list({})).find((row) => row.brand === 'openai');
  if (!cloud) throw new Error('Missing loopback OpenAI connection');
  await providers.setModelOverride({
    catalogueKey: 'openai/' + slug,
    patch: { kind: 'transcription', input: ['audio'] },
  });
  const { value: credential } = await providers.addCredential({
    connectionId: cloud.id,
    kind: 'api-key',
    label: 'Loopback',
    secretFormId: await t.providerForm(),
  });
  expect((await providers.test({ credentialId: credential.id })).value.ok).toBe(true);
  await providers.syncModels({ connectionId: cloud.id });
  const modelId = cloud.id + ':' + slug;
  await providers.setModelEnabled({ modelId, enabled: true });
  return { modelId, connectionId: cloud.id };
}
