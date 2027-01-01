import type { ElectronApplication } from '@playwright/test';
import { rpc } from '../../e2e/electron/launch';
import { createNativeChat } from '../../e2e/electron/native-chat';
import type { startStreamServer } from './stream-server';

type Server = Awaited<ReturnType<typeof startStreamServer>>;

/** Three sessions of `W-stream`. They ask nobody, so no card stops them. */
export async function sessions(app: ElectronApplication, server: Server) {
  const chat = await createNativeChat(
    app,
    { passphrase: 'a passphrase for a measurement' } as never,
    { url: server.url } as never,
  );
  const ids = [chat.conversationId];
  while (ids.length < 3) {
    const { value } = await rpc<{ value: { id: string } }>(app, 'conversations.create', {
      kind: 'session',
      agentIds: [chat.agentId],
    });
    ids.push(value.id);
  }
  return ids;
}

export const send = (app: ElectronApplication, ids: readonly string[]) =>
  Promise.all(
    ids.map((conversationId) =>
      rpc(app, 'sessions.send', { conversationId, text: 'Write.', delivery: 'queue' }),
    ),
  );
