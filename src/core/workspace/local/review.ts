import { constants, type Stats } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { KodaError } from '../../kernel';
import { fingerprintOf } from '../fingerprint';
import { openVerified, type FsEnv, type Verified } from './verified';

export type FileReview = (real: string, stat: Stats) => 'allow' | 'deny' | { fingerprint: string };

const deny = () =>
  new KodaError('guardrail.denied', { params: { reason: 'persistent_instructions' } });

export function requireReadable(review: FileReview | undefined, file: Verified) {
  const decision = review?.(file.real, file.stat);
  if (decision === 'deny') throw deny();
  return decision;
}

/** The approval binds a whole file, including the bytes outside the requested page. */
export async function checkVersion(review: FileReview | undefined, file: Verified) {
  if (!review) return;
  // A command may have replaced the contents while this handle was being read.
  const decision = requireReadable(review, { ...file, stat: await file.fh.stat() });
  if (!decision || decision === 'allow') return;
  const fingerprint = await fingerprintOf(file.fh);
  const current = await file.fh.stat();
  const fresh = review(file.real, current);
  if (
    typeof fresh === 'string' ||
    fingerprint !== decision.fingerprint ||
    fresh.fingerprint !== fingerprint ||
    current.ctimeMs !== file.stat.ctimeMs ||
    current.size !== file.stat.size ||
    current.mtimeMs !== file.stat.mtimeMs
  )
    throw deny();
}

/** Listing and search must not disclose names or snippets that a direct read would withhold. */
export async function visible(env: FsEnv, path: string, known?: Stats) {
  if (!env.review) return true;
  try {
    const stat = known ?? (await lstat(path));
    const status = env.review(path, stat);
    if (typeof status === 'string') return status === 'allow';
    if (!stat.isFile()) return false;
    const v = await openVerified(env, path, 'read', constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      await checkVersion(env.review, v);
      return true;
    } finally {
      await v.fh.close();
    }
  } catch {
    return false;
  }
}
