import { spawnSync } from 'node:child_process';

/** What the OpenSSH client of this computer makes of a file: the second opinion on our own reader. */

export const hasOpenSsh = spawnSync('ssh', ['-V'], { stdio: 'ignore' }).status === 0;

/** `ssh -G`: the effective settings for one name. Nothing is connected. */
export function effectiveConfig(file: string, alias: string): Map<string, string[]> {
  const { status, stdout, stderr } = spawnSync('ssh', ['-G', '-F', file, '--', alias], {
    encoding: 'utf8',
  });
  if (status !== 0) throw new Error(`ssh -G failed: ${stderr}`);
  const found = new Map<string, string[]>();
  for (const line of stdout.split(/\r?\n/)) {
    const at = line.indexOf(' ');
    if (at < 0) continue;
    const key = line.slice(0, at);
    found.set(key, [...(found.get(key) ?? []), line.slice(at + 1)]);
  }
  return found;
}
