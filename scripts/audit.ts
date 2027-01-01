/**
 * `pnpm audit:prod` (L29 AC 22): a production dependency with a high or critical advisory fails.
 * `pnpm audit` ends with 1 for an advisory and for a registry that does not answer. Those need
 * different people, so this reads the answer. No answer fails as well, after three attempts: a gate
 * that measured nothing has not passed.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import * as z from 'zod';

const Answer = z.object({
  advisories: z.record(
    z.string(),
    z.object({
      module_name: z.string(),
      severity: z.string(),
      title: z.string(),
      url: z.string(),
      patched_versions: z.string(),
      github_advisory_id: z.string(),
      findings: z.array(z.object({ paths: z.array(z.string()) })),
    }),
  ),
  // Without it the text is an error of the registry in JSON.
  metadata: z.object({ vulnerabilities: z.record(z.string(), z.number()) }),
});

/** An advisory that may stay for a while (L29 AC 22, R5270): one, on one path, with a last day. */
const Exceptions = z.array(
  z.strictObject({
    advisory: z.string().regex(/^GHSA(-[0-9a-z]{4}){3}$/),
    package: z.string().min(1),
    path: z.string().startsWith('.>'),
    reason: z.string().min(20),
    until: z.iso.date(),
  }),
);
export type AuditException = z.infer<typeof Exceptions>[number];
const LONGEST_DAYS = 90;

export function readExceptions(): AuditException[] {
  const file = resolve(import.meta.dirname, 'audit-exceptions.json');
  return Exceptions.parse(JSON.parse(readFileSync(file, 'utf8')));
}

/** One line for each thing that fails the job. `undefined`: this is no answer of an audit. */
export function judge(
  text: string,
  exceptions: readonly AuditException[],
  today: string,
): string[] | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const answer = Answer.safeParse(json);
  if (!answer.success) return undefined;
  const lines: string[] = [];
  const used = new Set<AuditException>();
  for (const a of Object.values(answer.data.advisories)) {
    if (a.severity !== 'high' && a.severity !== 'critical') continue;
    const paths = a.findings.flatMap((finding) => finding.paths);
    const open = paths.filter((path) => {
      const exception = exceptions.find(
        (e) =>
          e.advisory === a.github_advisory_id && e.package === a.module_name && e.path === path,
      );
      if (exception) used.add(exception);
      return !exception;
    });
    // An advisory that names no path is open too.
    if (open.length > 0 || paths.length === 0)
      lines.push(
        `${a.module_name} (${a.severity}, corrected in ${a.patched_versions}): ${a.title} ${a.url} ${open.join(', ')}`.trimEnd(),
      );
  }
  const last = new Date(Date.parse(today) + LONGEST_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const e of exceptions) {
    const name = `The exception for ${e.package} (${e.advisory})`;
    if (!used.has(e)) lines.push(`${name} matches nothing any more. Remove it.`);
    if (e.until < today) lines.push(`${name} ended on ${e.until}.`);
    if (e.until > last) lines.push(`${name} is longer than ${LONGEST_DAYS} days.`);
  }
  return lines.sort();
}

const PAUSES_MS = [0, 10_000, 30_000];

async function main(): Promise<number> {
  const exceptions = readExceptions();
  for (const pause of PAUSES_MS) {
    await wait(pause);
    const { stdout } = spawnSync('pnpm', ['audit', '--prod', '--json'], {
      encoding: 'utf8',
      shell: process.platform === 'win32',
      maxBuffer: 64 * 1024 * 1024,
    });
    const found = judge(stdout ?? '', exceptions, new Date().toISOString().slice(0, 10));
    if (!found) continue;
    for (const line of found) console.error(`✗ ${line}`);
    for (const e of exceptions)
      process.stdout.write(`Allowed until ${e.until}: ${e.package} ${e.advisory}. ${e.reason}\n`);
    process.stdout.write(`${found.length} problems in production dependencies\n`);
    return found.length > 0 ? 1 : 0;
  }
  console.error('✗ The registry gave no answer, so nothing was checked. Start the job again.');
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main();
