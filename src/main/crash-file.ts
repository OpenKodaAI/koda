import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** L01 §2: a crash file keeps the last 200 log lines of the Core. */
export const CRASH_LOG_LINES = 200;
/** A single line longer than this is cut (a runaway line must not fill the ring's memory). */
const MAX_LINE_CHARS = 16_384;

/** The last `capacity` lines of a child's output, fed chunk by chunk. */
export class LineRing {
  private lines: string[] = [];
  private partial = '';

  constructor(private readonly capacity = CRASH_LOG_LINES) {}

  push(chunk: string): void {
    const parts = (this.partial + chunk).split('\n');
    this.partial = (parts.pop() ?? '').slice(0, MAX_LINE_CHARS);
    for (const line of parts) if (line.length > 0) this.add(line);
  }

  /** The kept lines, oldest first, with a trailing partial line if any. */
  snapshot(): string[] {
    const all = this.partial.length > 0 ? [...this.lines, this.partial] : [...this.lines];
    return all.slice(-this.capacity);
  }

  private add(line: string): void {
    this.lines.push(line.slice(0, MAX_LINE_CHARS));
    if (this.lines.length > this.capacity) this.lines.splice(0, this.lines.length - this.capacity);
  }
}

export interface CrashInfo {
  /** When main saw the exit (epoch ms). */
  at: number;
  exitCode: number | null;
  /** A utility process reports only its exit code; a signal death has `exitCode` null. */
  signal: string | null;
  /** The supervisor state the Core was in. */
  state: string;
  lines: string[];
}

/**
 * Writes `crash/core-<ts>.json` (L01 §2), mode 0600 in a 0700 directory: the Core's last log lines
 * (already redacted by the Core's logger, L03 §5.6) and how it exited. Returns the path.
 */
export function writeCrashFile(crashDir: string, info: CrashInfo): string {
  mkdirSync(crashDir, { recursive: true, mode: 0o700 });
  const stamp = new Date(info.at).toISOString().replace(/[-:.]/g, '');
  const file = join(crashDir, `core-${stamp}.json`);
  writeFileSync(file, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
  return file;
}
