/** The container that builds for Linux: Debian 11 with fixed packages (Dockerfile), no network. */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { root } from './pins.ts';

const IMAGE = 'koda-host-build';

function docker(...args: string[]) {
  const { status, error } = spawnSync('docker', args, { stdio: ['ignore', 'inherit', 'inherit'] });
  if (error) throw error;
  if (status !== 0) throw new Error('docker ' + String(args[0]) + ' failed');
}

/** `mounts` are `<folder>:<path>[:ro]`. The script runs as the user who builds. */
export function inBuildImage(script: string, mounts: readonly string[]): void {
  docker('build', '--network', 'host', '-t', IMAGE, join(root, 'scripts/host-bundle'));
  const user = `${process.getuid?.()}:${process.getgid?.()}`;
  docker(
    ...['run', '--rm', '--network', 'none', '--user', user],
    ...mounts.flatMap((mount) => ['-v', mount]),
    ...[IMAGE, 'sh', '-c', script],
  );
}
