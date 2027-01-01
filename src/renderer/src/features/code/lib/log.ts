/** How a log or terminal line is colored. */
export type LogTone = 'error' | 'success' | 'warning' | 'command' | 'muted' | 'plain';

/** ANSI-like coloring for plain-text CI logs. */
export function classifyLogLine(line: string): LogTone {
  const text = line.trim();
  if (!text) return 'plain';
  // A `> 16 |` source pointer marks the failing line, so it is an error, not a command.
  if (/^>\s*\d+ \|/.test(text)) return 'error';
  if (text.startsWith('$ ') || text.startsWith('> ')) return 'command';
  if (/^(✘|✗|×|FAIL\b)|\bError\b|Error:|AssertionError|ENOENT|\bfailed\b|^>\s*\d+ \|/.test(text))
    return 'error';
  if (/^(✓|✔|PASS\b)|\bpassed\b|^Done in|✓ built/.test(text)) return 'success';
  if (/\bwarn(ing)?\b|Skipped|Cancelled|Timeout/i.test(text)) return 'warning';
  if (/^\s*\d+ \||^\s*\|\s*\^|^at /.test(text)) return 'muted';
  return 'plain';
}

/** Index of the first error line, to scroll to when a failing log opens. */
export function firstErrorLine(lines: string[]): number {
  return lines.findIndex((line) => classifyLogLine(line) === 'error');
}
