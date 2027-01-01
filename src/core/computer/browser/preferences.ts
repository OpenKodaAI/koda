import { open, lstat, mkdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { pageFailed } from './errors';

/**
 * The WebRTC rule in the profile (L23 §5.1, R4457). A policy of the person can override the switch in
 * Chrome and Edge, so the profile holds it too. The caller makes sure that no browser has the
 * profile, because Chromium writes this file from memory when it ends.
 */
const Preferences = z.looseObject({ webrtc: z.looseObject({}).optional() });
const MAX_BYTES = 64 * 1024 * 1024;

export async function writeWebrtcPreference(profileDir: string): Promise<void> {
  const folder = join(profileDir, 'Default');
  const file = join(folder, 'Preferences');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  if (!(await lstat(folder)).isDirectory()) throw pageFailed('preferences');
  const current = await read(file);
  const next = {
    ...current,
    webrtc: {
      ...current.webrtc,
      ip_handling_policy: 'disable_non_proxied_udp',
      udp_port_range: '',
    },
  };
  const temporary = join(folder, 'Preferences.koda');
  await rm(temporary, { force: true });
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(next));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
}

async function read(file: string): Promise<z.infer<typeof Preferences>> {
  const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (stat === null) return {};
  // A link or a damaged file stops the start. Without the rule, a page could learn the address.
  if (!stat.isFile() || stat.size > MAX_BYTES) throw pageFailed('preferences');
  try {
    return Preferences.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch {
    throw pageFailed('preferences');
  }
}
