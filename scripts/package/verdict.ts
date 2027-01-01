/** Reads what `--smoke` wrote. An app that is damaged writes anything, so it is checked first. */
import { SmokeReportSchema, type SmokeReport } from '../../src/main/smoke/report.ts';

/** These always run. A report without one of them is of an app that skipped its own check. */
export const EXPECTED = [
  'build-manifest',
  'fuses',
  'devtools',
  'core',
  'better-sqlite3',
  'sqlite-vec',
  'node-pty',
  'computer-driver',
  'ripgrep',
  'sandbox',
  'parts',
] as const;

export const readReport = (text: string): SmokeReport => SmokeReportSchema.parse(JSON.parse(text));

export function failedSteps({ ok, packaged, ms, steps }: SmokeReport): string[] {
  const problems = steps
    .filter((step) => !step.ok)
    .map((step) => `${step.name}: ${step.error ?? 'failed'}`);
  const names = new Set(steps.map(({ name }) => name));
  for (const name of EXPECTED) if (!names.has(name)) problems.push(`${name}: did not run`);
  if (!packaged) problems.push('This was not a packaged app');
  if (ms > 60_000) problems.push(`It took ${ms} ms of at most 60000`);
  if (!ok && problems.length === 0) problems.push('The app says that it failed and not why');
  return problems;
}

/** `unavailable` is an answer of the system. Where the package has to change that, it is a fault. */
export function confinedProblems(report: SmokeReport | undefined): string[] {
  const said = report?.steps.find(({ name }) => name === 'sandbox')?.saw ?? 'nothing';
  return /^active.*one command ran$/.test(said) ? [] : [`sandbox: ${said}`];
}
