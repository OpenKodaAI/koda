import type { JsonValue } from '../../db';
import { createProbeRunner } from '../../processes';
import { TAILSCALE_ENVIRONMENT, createTailnet } from '../../remote';
import type { Kernel } from './types';

/** The user's own Tailscale (L24 §5.1, ADR 0214), with what Koda keeps about its mapping there. */

const KEY = 'remote.tailnet';

export const buildTailnet = (k: Kernel) =>
  createTailnet({
    runner: createProbeRunner(process.env, TAILSCALE_ENVIRONMENT),
    platform: k.ports.runtime.platform as NodeJS.Platform,
    memory: {
      read: () => k.meta.get(KEY),
      write: (record) => k.db.write((tx) => k.meta.set(tx, KEY, record as unknown as JsonValue)),
    },
    logger: k.logger.child({ module: 'remote' }),
  });
