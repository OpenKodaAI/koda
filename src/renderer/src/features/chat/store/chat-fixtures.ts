import type { Harness } from '@/services/data/test-harness';
import type { ComposerSettings } from '@/domain';
import { emptyTranscript } from '@/services';
import { useChatStore } from './chat-store';

/** Tests only: an open, empty conversation in the store. */
export function seedChat(
  id: string,
  composer: ComposerSettings = { modelId: 'm', effort: 'medium', permissionMode: 'ask' },
): void {
  useChatStore.getState().seed(id, {
    coreId: id,
    transcript: emptyTranscript(id),
    composer,
    nextCursor: null,
    queuePaused: false,
  });
}

/** The default demo DM belongs to a CLI connection. Exercise native controls via the public switch. */
export async function selectNativeChat(h: Harness, id: string) {
  const model = (await h.client.providers.models({ kind: 'chat' })).find(
    (m) => m.id.endsWith(':gpt-6-mini') && m.enabled && m.available,
  );
  if (!model) throw new Error('Missing connected native model');
  await h.client.conversations.switchModel({
    id: id as `cnv_${string}`,
    modelId: model.id,
    providerConnectionId: model.providerId,
  });
}
