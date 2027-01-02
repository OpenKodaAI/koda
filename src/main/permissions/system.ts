import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { opendir } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import type { PermissionSystem } from './sources';

const REFUSED = new Set(['EPERM', 'EACCES']);

/**
 * Opens each folder and reads one name of it. macOS asks the person the first time, and this waits
 * for the answer. A folder that is not there says nothing.
 */
export async function lookInto(
  folders: readonly string[],
): ReturnType<PermissionSystem['folders']> {
  let seen = false;
  for (const folder of folders) {
    try {
      const open = await opendir(folder);
      await open.read().finally(() => open.close());
      seen = true;
    } catch (error) {
      if (REFUSED.has(String((error as NodeJS.ErrnoException).code))) return 'denied';
    }
  }
  return seen ? 'granted' : 'unknown';
}

const group = () => randomInt(0, 0x1_0000).toString(16);

/** An address that nobody has, on each network that this computer is in. */
export function neighbours(interfaces = networkInterfaces()): string[] {
  return Object.entries(interfaces).flatMap(([name, addresses]) =>
    (addresses ?? []).some(
      ({ address, internal }) => !internal && address.toLowerCase().startsWith('fe80:'),
    )
      ? [`fe80::${group()}:${group()}:${group()}:${group()}%${name}`]
      : [],
  );
}

/**
 * Makes macOS ask for the local network. Connecting a UDP socket is enough and sends nothing (Apple,
 * TN3179). It does not say what the person answered.
 */
export async function touchNetwork(addresses = neighbours()): Promise<void> {
  for (const address of addresses)
    await new Promise<void>((resolve) => {
      const socket = createSocket('udp6');
      const end = () => {
        socket.close();
        resolve();
      };
      socket.once('error', end);
      // The discard service, should anything ever be sent.
      socket.connect(9, address, () => {
        socket.off('error', end);
        end();
      });
    });
}
