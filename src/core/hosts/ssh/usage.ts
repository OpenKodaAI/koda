import type { Duplex } from 'node:stream';
import type { HostLink } from '../ports';

/** Counts what goes through a link without a channel of the pool: ways out and listeners. */
export function countUse(link: HostLink, onUse: () => void): { link: HostLink; used(): number } {
  let count = 0;
  const begin = () => {
    let held = true;
    count += 1;
    onUse();
    return () => {
      if (!held) return;
      held = false;
      count -= 1;
      onUse();
    };
  };
  const follow = (stream: Duplex) => stream.once('close', begin());

  return {
    used: () => count,
    link: {
      ...link,
      async dial(to, signal) {
        const stream = await link.dial(to, signal);
        follow(stream);
        return stream;
      },
      async listen(at, accept) {
        const end = begin();
        try {
          const listener = await link.listen(at, (stream) => {
            follow(stream);
            accept(stream);
          });
          return {
            port: listener.port,
            async close() {
              end();
              await listener.close();
            },
          };
        } catch (error) {
          end();
          throw error;
        }
      },
    },
  };
}
