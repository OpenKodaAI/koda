import { expect } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';

export async function checkTranscript(client: KodaClient) {
  const [model] = await client.providers.models({ kind: 'chat', enabledOnly: true });
  const [dm] = (await client.conversations.list({ kind: 'dm' })).items;
  if (!dm || !model) throw new Error('an available model and a direct conversation are required');
  const { id } = dm;
  await expect(
    client.conversations.switchModel({
      id,
      providerConnectionId: model.providerId,
      modelId: `${model.providerId}:missing`,
    }),
  ).rejects.toMatchObject({ code: 'model.unavailable' });
  const selected = await client.conversations.switchModel({
    id,
    providerConnectionId: model.providerId,
    modelId: model.id,
  });
  expect(selected.value).toMatchObject({
    handoff: false,
    conversation: { id, modelId: model.id, providerConnectionId: model.providerId },
  });
  const [session] = await client.sessions.list({ conversationId: id });
  if (!session) throw new Error('a switch opens the active session');
  expect((await client.sessions.rebuildProjection({ sessionId: session.id })).value.rebuilt).toBe(
    1,
  );
  await expect(
    client.sessions.rebuildProjection({ sessionId: 'ses_01JM0CK0000000000000000099' }),
  ).rejects.toMatchObject({ code: 'session.not_found' });
  const page = await client.messages.list({ conversationId: id });
  // R5731: the note gives the name of the new model, as `model`.
  expect(
    page.items.flatMap(({ notice }) =>
      notice?.kind === 'run' && notice.key === 'run.notice.model_switched'
        ? [Object.keys(notice.params ?? {}).filter((name) => name !== 'from')]
        : [],
    ),
  ).toContainEqual(['model']);
  const markdown = await client.conversations.export({ id, format: 'markdown' });
  expect(markdown.value.path).toMatch(/\.md$/);
}
