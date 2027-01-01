import { directChatRoute } from '@/services';
import { sendMessage } from '../store/chat-commands';

/**
 * Says something to an agent from outside its chat: opens the direct chat, sends, and answers the
 * route to go to. `undefined` when nothing was sent; the data layer has said why.
 */
export async function askAgent(agentId: string, text: string): Promise<string | undefined> {
  const route = await directChatRoute(agentId).catch(() => undefined);
  const id = route?.split('/').at(-1);
  if (!route || !id) return undefined;
  return (await sendMessage(id, { text })) ? route : undefined;
}
