import * as z from 'zod';
import type { PtyPort } from '../api/pty';
import { realClock } from '../kernel';
import { servePty } from './pty-server';
interface Parent {
  on(event: 'message', listen: (event: { ports: PtyPort[]; data: unknown }) => void): void;
}
const parent = (process as unknown as { parentPort?: Parent }).parentPort;
const exit = () => process.exit(0);
if (parent) {
  let port: PtyPort | undefined;
  const visibility = z.strictObject({ op: z.literal('visible'), visible: z.boolean() });
  parent.on('message', ({ ports, data }) => {
    if (port) {
      const message = visibility.safeParse(data);
      if (message.success) port.postMessage(message.data);
      return;
    }
    port = ports[0];
    if (!port) process.exit(1);
    servePty(realClock, port, exit);
  });
} else if (process.send) {
  servePty(
    realClock,
    {
      postMessage(message) {
        if (process.connected) process.send?.(message, () => {});
      },
      on(event, listener) {
        process.on(event === 'close' ? 'disconnect' : 'message', listener);
      },
      close: () => process.disconnect?.(),
    },
    exit,
  );
} else process.exit(1);
