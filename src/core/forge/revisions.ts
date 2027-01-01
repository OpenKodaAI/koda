import type { Client } from './client';
import { files } from './diff';
import { fail, oid, row, type Row } from './protocol';
import { branches, present, rawPull } from './pulls';

export type ReviewRevision = ReturnType<typeof branches> & {
  baseSha?: string;
  startSha?: string;
};

function revisionOf(c: Client, v: Row): ReviewRevision {
  const revision: ReviewRevision = branches(c, v);
  if (c.gl) {
    const refs = row(v.diff_refs ?? {});
    if (refs.head_sha != null && refs.head_sha !== revision.headSha) fail('forge.head_changed');
    if (refs.base_sha != null) revision.baseSha = oid(c.t, refs.base_sha);
    if (refs.start_sha != null) revision.startSha = oid(c.t, refs.start_sha);
  } else {
    const base = c.bb ? row(row(v.destination).commit ?? {}).hash : row(v.base).sha;
    if (base != null) revision.baseSha = oid(c.t, base);
  }
  return revision;
}

function matches(current: ReviewRevision, expected: ReviewRevision | string) {
  if (typeof expected === 'string') return current.headSha === expected;
  return (
    current.headSha === expected.headSha &&
    current.sourceBranch === expected.sourceBranch &&
    current.targetBranch === expected.targetBranch &&
    current.baseSha === expected.baseSha &&
    current.startSha === expected.startSha
  );
}

export async function readReview(c: Client, n: number, expected?: ReviewRevision | string) {
  const raw = await rawPull(c, n);
  const revision = revisionOf(c, raw);
  if (expected !== undefined && !matches(revision, expected)) fail('forge.head_changed');
  return { raw, revision };
}

export async function reviewSource(c: Client, n: number) {
  const { raw, revision } = await readReview(c, n);
  return { pull: present(c, raw), revision };
}

// Forge file endpoints follow the pull number even when the reviewed revision changes.
export async function reviewedFiles(c: Client, n: number, expected: ReviewRevision) {
  const list = await files(c, n);
  await readReview(c, n, expected);
  return list;
}
