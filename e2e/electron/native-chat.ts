import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { FakeProviderServer } from '../../test/fake-provider-http';
import type { DesktopScenario } from './desktop';
import { rpc } from './launch';

export async function createNativeChat(
  app: ElectronApplication,
  desktop: DesktopScenario,
  server: FakeProviderServer,
) {
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  // A reload re-reads the onboarding state: mark it done so the window stays on the chat.
  await rpc(app, 'onboarding.complete', {
    skipped: true,
    idempotencyKey: '01JM0CK00000000000000E2E01',
  });
  const connection = await rpc<{ value: { id: string } }>(app, 'providers.addConnection', {
    kind: 'local',
    brand: 'ollama',
    name: 'Fake Ollama',
    baseUrl: server.url,
  });
  const credential = await rpc<{ value: { id: string } }>(app, 'providers.addCredential', {
    connectionId: connection.value.id,
    kind: 'local',
    label: 'Local',
  });
  await rpc(app, 'providers.test', { credentialId: credential.value.id });
  await rpc(app, 'providers.syncModels', { connectionId: connection.value.id });
  const models = await rpc<
    { id: string; enabled: boolean; available: boolean; name: string; slug: string }[]
  >(app, 'providers.models', {
    connectionId: connection.value.id,
  });
  const model = models.find((m) => m.enabled);
  if (!model) throw new Error('the fake server listed no enabled model');
  const agent = await rpc<{ value: { id: string; storage: { outputDir: string } } }>(
    app,
    'agents.create',
    {
      form: {
        templateId: null,
        name: 'Rhea',
        role: 'Helper',
        description: '',
        mascot: { seed: 'rhea', shape: 'circle', hue: 'moss', accessory: 'none' },
        providerId: connection.value.id,
        modelId: model.id,
        effort: 'medium',
        instructions: 'Do what the user asks with the tools you have, then say done.',
        tools: [],
        skills: [],
        disabledSkills: [],
        knowledge: [],
        permissions: {
          mode: 'ask',
          canSendMessages: false,
          canSpendMoney: false,
          canDeleteFiles: false,
          canPublish: false,
          audience: 'only-me',
        },
      },
    },
  );
  const dm = await rpc<{ value: { id: string } }>(app, 'conversations.create', {
    kind: 'dm',
    agentIds: [agent.value.id],
  });
  return {
    conversationId: dm.value.id,
    modelId: model.id,
    models: models.filter(({ enabled, available }) => enabled && available),
    agentId: agent.value.id,
    outputDir: agent.value.storage.outputDir,
  };
}

export async function navigateToChat(
  page: Page,
  conversationId: string,
  placeholder = /^Message Rhea/,
) {
  await page.evaluate((id) => {
    window.location.hash = `#/chat/${id}`;
  }, conversationId);
  const composer = page.getByPlaceholder(placeholder);
  await expect(composer).toBeVisible({ timeout: 20000 });
  return composer;
}
