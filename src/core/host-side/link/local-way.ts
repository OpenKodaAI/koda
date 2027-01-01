import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { localWayName } from '../../link';

/**
 * How this Core reaches a model server of its desktop (L24b §5.15): over the socket, or the port,
 * that the desktop opened for it. Nothing here tells whether the server answers.
 */

const PortSchema = z.coerce.number().int().min(1).max(65_535);

export function localWays(run: string, linked: () => boolean) {
  return async (origin: string): Promise<{ socketPath: string } | { port: number } | undefined> => {
    const at = join(run, localWayName(origin));
    const socketPath = `${at}.sock`;
    if (await lstat(socketPath).catch(() => undefined)) return { socketPath };
    // Once the link is down, anybody on this host may have the port.
    if (!linked()) return undefined;
    const text = await readFile(`${at}.port`, 'utf8').catch(() => '');
    const port = PortSchema.safeParse(text.trim());
    return port.success ? { port: port.data } : undefined;
  };
}
