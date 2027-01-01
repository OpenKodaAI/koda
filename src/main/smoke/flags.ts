import { resolve } from 'node:path';

const REPORT = '--smoke-report=';

/** `--smoke [--smoke-report=<file>]`. Undefined: a usual start. */
export function smokeFlags(argv: readonly string[]): { reportFile?: string } | undefined {
  if (!argv.includes('--smoke')) return undefined;
  const file = argv.find((arg) => arg.startsWith(REPORT))?.slice(REPORT.length);
  return file ? { reportFile: resolve(file) } : {};
}
