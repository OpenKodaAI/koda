import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/websocket';
import { WebSocket } from 'ws';
import { RefusedTextSchema } from '@koda/contracts/entities/remote';
import type { KodaClient } from '@koda/contracts/rpc';
import type { Phone } from './m10-remote-phone';

/** The API of the Core as the app on a phone calls it. */

type SocketOfLink = ConstructorParameters<typeof RPCLink>[0]['websocket'];

/** The last word of the Core to this phone, if there was one (L24 §5.5). */
const words = new WeakMap<Phone, string>();
export const lastWord = (phone: Phone): string | undefined => words.get(phone);

/**
 * The API client of the phone's app, whose messages go through the encrypted channel. The client of
 * oRPC throws on a text that is not one of its own, so the app takes the last word out before.
 */
export function clientOver(phone: Phone): KodaClient {
  const target = new EventTarget();
  void (async () => {
    try {
      for (;;) {
        const data = await phone.hear();
        // Not every text of oRPC is JSON as a whole.
        if (data.startsWith('{"refused":') && RefusedTextSchema.parse(JSON.parse(data)))
          words.set(phone, data);
        else target.dispatchEvent(new MessageEvent('message', { data }));
      }
    } catch {
      target.dispatchEvent(new Event('close'));
    }
  })();
  const socket = Object.assign(target, {
    readyState: WebSocket.OPEN as number,
    send: (text: string) => phone.say(text),
  });
  void phone.ended.then(() => (socket.readyState = WebSocket.CLOSED));
  return createORPCClient(new RPCLink({ websocket: socket as unknown as SocketOfLink }));
}
