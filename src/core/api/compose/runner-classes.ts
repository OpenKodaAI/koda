import type { ToolClass } from '@koda/contracts/entities/tool';
import { parseCommandLine, type CommandLine } from '../../guardrails';

/**
 * The classes T declares for one shell line (L08 §5.10, L09 §5.7.3), from G's argv parser. Always
 * `execute` (G's decide alone downgrades a read-only line to `read`, and only with the sandbox on),
 * plus `write` for an output redirection to anything but `/dev/null`: a class is only ever added,
 * so a line never gets a wider decision than plain `execute`. An unparsable line stays `execute`.
 */
export function shellLineClasses(
  command: string,
  platform: 'posix' | 'win32' = process.platform === 'win32' ? 'win32' : 'posix',
): ToolClass[] {
  const classes: ToolClass[] = ['execute'];
  let line: CommandLine;
  try {
    line = parseCommandLine(command, platform);
  } catch {
    return classes;
  }
  const visit = (commands: readonly CommandLine['commands'][number][]): boolean =>
    commands.some(
      (c) =>
        c.redirects.some(
          (r) =>
            ['>', '>>', '2>', '&>'].includes(r.op) &&
            (r.target === null || r.target.text !== '/dev/null'),
        ) || visit(c.inner),
    );
  if (line.opaque || visit(line.commands)) classes.push('write');
  return classes;
}
