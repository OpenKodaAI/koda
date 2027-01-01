import { statSync } from 'node:fs';
import { release } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { BuildInfo } from './ports';

/**
 * `app.about`'s build part before L29's build manifest exists (M11): only what this process
 * really knows. `commit` is `null` (unknown); the build date is when this Core file was built (its
 * modification time), `null` when that cannot be read; a build without a manifest is a development build: unsigned, channel
 * `dev`, updates `off` (§5.10 "Updates are off in development builds").
 */
export function localBuildInfo(args: {
  version: string;
  platform: string;
  node: string;
  electron?: string | undefined;
  schemaHead: string | null;
}): BuildInfo {
  let built: string | null;
  try {
    built = statSync(fileURLToPath(import.meta.url)).mtime.toISOString();
  } catch {
    built = null;
  }
  return {
    version: args.version,
    commit: null,
    buildDate: built,
    channel: 'dev',
    signingTrack: 'unsigned',
    updateMode: 'off',
    electron: args.electron ?? null,
    chromium: process.versions['chrome'] ?? null,
    node: args.node,
    os: `${args.platform} ${release()}`,
    arch: process.arch,
    schemaVersion: args.schemaHead,
  };
}
