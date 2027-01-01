import type { ProjectsDeps } from './ports';

/**
 * How many lines the new files of a checkout on a host have. One command answers for all of them:
 * a question for each file would take a round trip each (L24b §5.5).
 */

/** Regular text files of at most 1 MiB. `find` follows no link, and no name can be an option. */
const COUNT = `xargs -0 sh -c 'find "$@" -prune -type f -links 1 -size +0 -size -2049 -exec grep -Ic "" /dev/null {} +' koda`;

export async function linesOnHost(
  { workspace }: Pick<ProjectsDeps, 'workspace'>,
  root: string,
  files: readonly string[],
  signal: AbortSignal,
): Promise<Map<string, number>> {
  const lines = new Map<string, number>();
  // The answer has one file on each line.
  const asked = files.filter((path) => !/[\r\n]/.test(path) && !path.endsWith('/'));
  if (!asked.length || workspace.platform === 'win32') return lines;
  const proc = await workspace.exec('/bin/sh', ['-c', COUNT], {
    owner: 'git',
    cwd: root,
    env: { LC_ALL: 'C' },
    stdin: Buffer.from(asked.map((path) => `./${path}\0`).join('')),
    stdoutOnly: true,
    timeoutMs: 15_000,
    signal,
  });
  const chunks: Uint8Array[] = [];
  for await (const chunk of proc.output) chunks.push(chunk);
  // A file that went meanwhile makes the command fail, and the others have their answer.
  await proc.exited;
  const known = new Set(asked);
  for (const line of Buffer.concat(chunks).toString().split('\n')) {
    const [, path, count] = /^\.\/(.*):(\d{1,7})$/.exec(line) ?? [];
    // Nothing is counted in a binary file. How many lines it has is not known then.
    if (path !== undefined && known.has(path) && Number(count) > 0) lines.set(path, Number(count));
  }
  return lines;
}
