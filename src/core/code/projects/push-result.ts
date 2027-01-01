import { KodaError } from '../../kernel';

export function checkPush(result: { exitCode: number; data: string }) {
  if (!result.exitCode) return;
  // Only an explicit per-ref porcelain status proves the remote refused the update.
  const summary = result.data
    .split('\n')
    .find((line) => line.startsWith('!\t'))
    ?.split('\t')[2];
  if (!summary) throw new KodaError('run.outcome_unknown');
  if (/non-fast-forward|stale info|fetch first/i.test(summary))
    throw new KodaError('git.rejected_non_fast_forward');
  throw new KodaError('git.not_pushed');
}
