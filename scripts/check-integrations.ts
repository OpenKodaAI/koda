import { writeFile } from 'node:fs/promises';
import { live } from './check-integrations-live.ts';
import {
  baseline,
  checkIntegrations,
  releaseCatalogue,
  renderIssue,
  snapshotDate,
} from './check-integrations-report.ts';

function options() {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const mode = args.includes('--release')
    ? 'release'
    : args.includes('--weekly')
      ? 'weekly'
      : 'manual';
  const network = args.includes('--live');
  const candidate = args.find((a) => a.startsWith('--candidate='))?.slice('--candidate='.length);
  if (candidate !== undefined && (mode !== 'release' || !network || !candidate.endsWith('.json')))
    throw new Error('usage');
  const allowed = new Set<string>();
  if (mode !== 'manual') allowed.add('--' + mode);
  if (network) allowed.add('--live');
  if (candidate) allowed.add('--candidate=' + candidate);
  if (!args.every((a) => allowed.delete(a))) throw new Error('usage');
  return { mode, network, candidate };
}

async function run() {
  const { mode, network, candidate } = options();
  const report = await checkIntegrations(network ? live : baseline);
  const issue = renderIssue(report);
  if (candidate)
    await writeFile(candidate, JSON.stringify(releaseCatalogue(report), null, 2) + '\n', {
      flag: 'wx',
    });
  process.stdout.write(
    JSON.stringify(
      {
        mode,
        source: network ? 'network' : 'offline',
        checked: network ? new Date().toISOString() : snapshotDate,
        evidence: 'public metadata only, no authenticated checks',
        ...report,
        issue,
      },
      null,
      2,
    ),
  );
  if (issue) process.exitCode = 1;
}
run().catch(() => {
  console.error(
    'Public check unavailable. Use [--weekly | --release] [--live]. A new --candidate=file.json requires --release --live.',
  );
  process.exitCode = 2;
});
