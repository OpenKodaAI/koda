import * as z from 'zod';
import { TrustPreviewSchema } from '@koda/contracts/entities/code';
import { KodaError } from '../../kernel';
import { publishEvent } from '../../db';
import type { ProjectService } from '../ports';
import type { ProjectsDeps } from './ports';
import { grant, type Catalog, type Repo } from './catalog';
import { plainReview } from './plain';
import { comparison } from './observations';
import { contained, hash } from './shared';
const entries = z.array(
  z
    .string()
    .min(1)
    .max(4096)
    .refine((s) => !s.includes('\0')),
);
const config = z.strictObject({
  include: entries.max(2000).default([]),
  link: entries.max(2000).default([]),
  setup: entries.max(100).default([]),
  archive: entries.max(100).default([]),
});
export async function textFile(d: ProjectsDeps, root: string, path: string) {
  const file = await contained(d, root, path);
  const st = await d.workspace.lstat(file);
  if (!st) return '';
  if (st.kind !== 'file' || st.size > 1024 * 1024 || st.nlink > 1)
    throw new KodaError('code.path_denied');
  return new TextDecoder('utf8', { fatal: true }).decode(await d.workspace.readFile(file));
}
export async function configuration(d: ProjectsDeps, root: string) {
  try {
    return config.parse(JSON.parse((await textFile(d, root, '.koda/worktree.json')) || '{}'));
  } catch {
    throw new KodaError('code.script_not_approved');
  }
}
export async function preview(...args: Parameters<typeof reviewed>) {
  return (await reviewed(...args)).preview;
}
async function reviewed(
  d: ProjectsDeps,
  c: Catalog,
  r: Repo,
  signal = new AbortController().signal,
  folder?: Awaited<ReturnType<ProjectsDeps['trust']['preview']>>,
) {
  const w = c.primary(r.id);
  const { configHash, configFiles } = folder ?? (await d.trust.preview(r.path));
  const info = w.git ? await d.git.inspect(w.root, signal) : await plainReview(d, w.root);
  // Without Git there are no worktrees, and these files are only for them.
  const scripts = w.git ? await configuration(d, r.path) : config.parse({});
  const include = w.git ? await textFile(d, r.path, '.worktreeinclude') : '';
  const stat = await d.workspace.lstat(r.path);
  const reviewHash = hash([
    r.id,
    r.path,
    configHash,
    stat?.dev,
    stat?.ino,
    info.gitConfigHash,
    scripts,
    include,
  ]);
  function view(commands: string[], approved: string | null) {
    return commands.length
      ? {
          hash: hash(commands),
          commands: commands.map((s) => d.redact(s).slice(0, 4096)),
          approved: c.trusted(r) && hash(commands) === approved,
        }
      : undefined;
  }
  const { basis, changedKeys } = comparison(
    info.observations,
    c.trusted(r) ? r.git_review : null,
    d.redact,
  );
  return {
    basis,
    preview: TrustPreviewSchema.parse({
      ...(changedKeys ? { changedKeys } : {}),
      gitConfigHash: info.gitConfigHash,
      entries: [
        ...info.entries.map((entry) => ({
          ...entry,
          name: d.redact(entry.name).slice(0, 4096) || '[redacted]',
        })),
        ...configFiles.map((name) => ({ kind: 'file', name, display: name })),
      ],
      realpath: w.root,
      reviewHash,
      setup: view(scripts.setup, r.setup_script_hash_ok),
      archive: view(scripts.archive, r.archive_script_hash_ok),
    }),
  };
}
export function approvals(
  d: ProjectsDeps,
  c: Catalog,
): Pick<ProjectService, 'trustProject' | 'approveScripts' | 'confirmGitConfig'> {
  type Confirm = {
    repoId: string;
    reviewHash?: string;
    gitConfigHash?: string;
    setupHash?: string | undefined;
    archiveHash?: string | undefined;
  };
  function confirm(input: Confirm, caller: Parameters<ProjectService['trustProject']>[1]) {
    return c.projects.run(input.repoId, async () => {
      const r = c.row(input.repoId);
      if (!input.reviewHash && !c.trusted(r)) throw new KodaError('code.untrusted');
      if (!input.reviewHash && !r.git) throw new KodaError('git.not_a_repository');
      const prior = d.trust.current(r.path);
      c.primary(r.id);
      const folder = await d.trust.preview(r.path);
      const { preview: current, basis } = await reviewed(d, c, r, caller.signal, folder);
      if (prior !== d.trust.current(r.path)) throw new KodaError('code.hash_stale');
      if (
        (input.reviewHash && input.reviewHash !== current.reviewHash) ||
        (input.gitConfigHash && input.gitConfigHash !== current.gitConfigHash) ||
        (input.setupHash && input.setupHash !== current.setup?.hash) ||
        (input.archiveHash && input.archiveHash !== current.archive?.hash)
      )
        throw new KodaError('code.hash_stale');
      const next = {
        ...r,
        git_review: input.reviewHash || input.gitConfigHash ? basis : r.git_review,
        git_config_hash:
          input.reviewHash || input.gitConfigHash ? current.gitConfigHash : r.git_config_hash,
        setup_script_hash_ok: input.reviewHash ? null : (input.setupHash ?? r.setup_script_hash_ok),
        archive_script_hash_ok: input.reviewHash
          ? null
          : (input.archiveHash ?? r.archive_script_hash_ok),
      };
      const now = d.clock.now();
      return d.trust.sign(
        r.path,
        grant(next),
        caller.principal,
        (tx) => {
          if (grant(r) !== grant(c.row(r.id))) throw new KodaError('code.hash_stale');
          tx.conn
            .prepare(
              "update repos set trust='trusted',git_config_hash=?,git_review=?,trusted_at=?,updated_at=?,setup_script_hash_ok=?,archive_script_hash_ok=? where id=?",
            )
            .run(
              next.git_config_hash,
              next.git_review,
              now,
              now,
              next.setup_script_hash_ok,
              next.archive_script_hash_ok,
              r.id,
            );
          publishEvent(d, tx, 'repo.trusted', caller.principal, { repoId: r.id });
          return {
            value: { ...c.repo(r.id), trust: 'trusted' as const },
            changeSeq: c.feed(tx, r.id),
          };
        },
        { configHash: folder.configHash, prior },
      );
    });
  }
  return { trustProject: confirm, approveScripts: confirm, confirmGitConfig: confirm };
}
