import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as z from 'zod';
import { issueText, planIssues } from './report.ts';

/**
 * One GitHub issue for each metric whose trend alarm fires, labelled `perf-trend` (L27 §5.4). Runs
 * after `pnpm perf --history …` in CI, where `gh` has the token of the job.
 */
const AlarmsSchema = z.array(
  z.strictObject({ id: z.string(), before: z.number(), now: z.number(), by: z.number() }),
);
const OpenSchema = z.array(z.object({ number: z.number(), title: z.string() }));

const runs = resolve(import.meta.dirname, '../test-results/perf');
const newest = existsSync(runs) ? readdirSync(runs).sort().at(-1) : undefined;
const file = newest === undefined ? '' : resolve(runs, newest, 'alarms.json');
const alarms = existsSync(file) ? AlarmsSchema.parse(JSON.parse(readFileSync(file, 'utf8'))) : [];

const gh = (...args: string[]) => execFileSync('gh', args, { encoding: 'utf8' });
if (alarms.length > 0) {
  gh('label', 'create', 'perf-trend', '--force', '--description', 'A speed that became worse');
  const listed = gh(
    ...['issue', 'list', '--label', 'perf-trend', '--state', 'open'],
    ...['--limit', '200', '--json', 'number,title'],
  );
  const run = process.env['GITHUB_RUN_ID'] ?? 'a run on this machine';
  for (const { alarm, title, number } of planIssues(alarms, OpenSchema.parse(JSON.parse(listed))))
    if (number === undefined)
      gh(
        'issue',
        'create',
        '--label',
        'perf-trend',
        '--title',
        title,
        '--body',
        issueText(alarm, run),
      );
    else gh('issue', 'comment', String(number), '--body', issueText(alarm, run));
}
