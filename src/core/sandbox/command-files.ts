import type { Stats } from 'node:fs';
import { isAbsolute } from 'node:path';
import * as z from 'zod';
import type { Db, WriteTx } from '../db';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../kernel';
import {
  exactStat,
  fileIdentity,
  inventory,
  isInstruction,
  pathKey,
  type Instruction,
} from './instruction-guard';
import { baseline, checkRoots, cliRoot, type Baseline } from './command-files-baseline';
import { gitInventory } from './git-inventory';
import type { SandboxProfile } from './ports';
import { protectNewMetadata } from './git-reconcile';
import { sameStamp, scanRoots, under } from './scan';

export interface CommandFileDeps {
  db: Db;
  ids: IdGenerator;
  clock: Clock;
  platform: NodeJS.Platform;
  logger: Logger;
  review?(runId: string, count: number, tx: WriteTx): string;
  changedFiles?(runId: string, changed: readonly string[]): Promise<void>;
}

interface Start {
  roots: readonly string[];
  runId: string | null;
  stepId: string | null;
  cacheDir?: string | null;
  /** Let the caller attribute only the exact versions in this completed inventory. */
  onChanges?(paths: readonly string[], current: (path: string, stat: Stats) => boolean): void;
}

const paths = z.array(z.string().refine(isAbsolute));
interface Pending {
  id: string;
  run_id: string | null;
  roots: string;
  git_before: string;
  instruction_before: string;
}

interface Decision {
  fingerprint: string;
  allowed: number;
}

export type CommandFiles = ReturnType<typeof createCommandFiles>;

/** Durable from before spawn through the atomic publication of files and their single approval. */
export function createCommandFiles(deps: CommandFileDeps) {
  const { db, platform } = deps;
  const interrupted = db.conn
    .prepare('select * from sandbox_commands where scan_complete = 0')
    .all() as Pending[];
  const active = new Map<string, { roots: readonly string[]; stamps: Map<string, string> }>();
  for (const row of interrupted) {
    const known = baseline.safeParse(JSON.parse(row.instruction_before));
    const stamps = new Map((known.data ?? []).map(([key, stamp]) => [key, stamp]));
    active.set(row.id, { roots: paths.parse(JSON.parse(row.roots)), stamps });
  }
  // File rowids reflect publication order even for overlapping commands or a frozen wall clock.
  const latest = db.conn.prepare(`
    select f.fingerprint,
      (a.kind = 'instructions.write' and a.blocking = 0 and a.run_id = c.run_id and a.step_id is null
       and a.state = 'answered' and a.answer = 'allow-once') as allowed
    from sandbox_instruction_files f join sandbox_commands c on f.command_id = c.id
    left join approvals a on c.approval_id = a.id
    where f.path = ? or f.identity = ? order by f.rowid desc limit 1`);

  function review(path: string, stat: Stats) {
    const key = pathKey(path, platform);
    for (const { roots, stamps } of active.values()) {
      if (!under(path, roots)) continue;
      // A changed ordinary file can be the target of an instruction link created after spawn.
      // Its role cannot be known safely until every overlapping inventory has finished.
      if (isInstruction(path, roots) || (stat.isFile() && !sameStamp(stamps.get(key), stat))) {
        return 'deny' as const;
      }
    }
    const exact = exactStat(path, stat);
    if (!exact) return 'deny' as const;
    const row = latest.get(key, fileIdentity(exact)) as Decision | undefined;
    if (!row) return 'allow' as const;
    if (row.allowed !== 1 || !row.fingerprint) return 'deny' as const;
    return { fingerprint: row.fingerprint };
  }

  function publish(id: string, runId: string | null, changes: readonly Instruction[]) {
    db.write((tx) => {
      const { conn } = tx;
      const acquired = conn
        .prepare(
          `
        update sandbox_commands set finished_at = ?, scan_complete = 1,
          roots = '[]', git_before = '[]', instruction_before = '[]' where id = ? and scan_complete = 0
      `,
        )
        .run(deps.clock.now(), id);
      if (acquired.changes === 0) return;
      if (!changes.length) {
        conn.prepare('delete from sandbox_commands where id = ?').run(id);
        return;
      }
      const insert = conn.prepare(`
        insert into sandbox_instruction_files (command_id, path, identity, fingerprint) values (?, ?, ?, ?)
      `);
      for (const file of changes) insert.run(id, file.key, file.identity, file.fingerprint);
      if (runId && deps.review && conn.prepare('select 1 from runs where id = ?').get(runId)) {
        const approval = deps.review(runId, changes.length, tx);
        conn.prepare('update sandbox_commands set approval_id = ? where id = ?').run(approval, id);
      }
    });
    active.delete(id);
  }

  async function finish(
    id: string,
    runId: string | null,
    existing: readonly string[],
    before: Baseline,
    cache?: string | null,
    onChanges?: Start['onChanges'],
  ) {
    const roots = active.get(id)?.roots;
    if (!roots) return;
    checkRoots(roots, before, platform, !!onChanges);
    const canonical = await scanRoots(roots);
    if (canonical.some((root, i) => roots[i] !== root)) throw new KodaError('guardrail.scope_race');
    const after = await inventory(roots, 'after', platform, cache);
    checkRoots(roots, before, platform, !!onChanges);
    const isolated = await protectNewMetadata(new Set(existing), after.git);
    if (isolated) deps.logger.warn('sandbox.git_metadata_quarantined', { count: isolated });
    const original = new Map(
      before.map(([key, stamp, fingerprint]) => [key, { stamp, fingerprint }]),
    );
    const changed = (key: string) => original.get(key)?.stamp !== (after.stamps.get(key) ?? '');
    const changes = [...after.instructions.values()].filter(
      (file) => changed(file.key) || original.get(file.key)?.fingerprint !== file.fingerprint,
    );
    if (runId && (deps.changedFiles || onChanges)) {
      const paths = [...after.names].filter(([key]) => changed(key)).map(([, name]) => name);
      if (paths.length) await deps.changedFiles?.(runId, paths);
      if (onChanges) {
        const observed = new Map(
          paths.map((path) => [path, after.stamps.get(pathKey(path, platform))]),
        );
        onChanges(paths, (path, stat) => sameStamp(observed.get(path), stat));
      }
    }
    publish(id, runId, changes);
  }

  async function start(input: Start) {
    const { roots, runId, stepId, cacheDir } = input;
    const markers = input.onChanges ? roots.map((path) => cliRoot(path, platform)) : [];
    const initial = await inventory(roots, 'before', platform, cacheDir);
    const keys = new Set([...initial.stamps.keys(), ...initial.instructions.keys()]);
    const before: Baseline = [...keys].map((key) => [
      key,
      initial.stamps.get(key) ?? '',
      initial.instructions.get(key)?.fingerprint ?? null,
    ]);
    checkRoots(roots, markers, platform);
    before.push(...markers);
    const id = deps.ids.ulid();
    db.write(({ conn }) => {
      conn
        .prepare(
          `insert into sandbox_commands
        (id, run_id, step_id, roots, git_before, instruction_before, started_at) values (?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          runId,
          stepId,
          JSON.stringify(roots),
          JSON.stringify(initial.git.existing),
          JSON.stringify(before),
          deps.clock.now(),
        );
    });
    active.set(id, { roots, stamps: initial.stamps });
    let finishing: Promise<void> | undefined;
    return {
      git: initial.git,
      roots,
      finish: () =>
        (finishing ??= finish(id, runId, initial.git.existing, before, cacheDir, input.onChanges)),
    };
  }

  async function recover() {
    // Only commands observed before this boot may be completed by the orphan reaper.
    for (const row of interrupted) {
      if (!active.has(row.id)) continue;
      try {
        await finish(
          row.id,
          row.run_id,
          paths.parse(JSON.parse(row.git_before)),
          baseline.parse(JSON.parse(row.instruction_before)),
        );
      } catch {
        deps.logger.warn('sandbox.review_pending_recovery', {});
      }
    }
  }
  return { start, review, recover };
}

export async function beginScan(profile: SandboxProfile, logger: Logger, files?: CommandFiles) {
  const cacheDir = profile.cacheDir ? ((await scanRoots([profile.cacheDir]))[0] ?? null) : null;
  const roots = await scanRoots([
    ...profile.writeRoots,
    ...(profile.runTempDir ? [profile.runTempDir] : []),
    ...(cacheDir ? [cacheDir] : []),
  ]);
  if (!files) return gitOnly(roots, logger);
  return files.start({
    roots,
    runId: profile.runId ?? null,
    stepId: profile.stepId ?? null,
    cacheDir,
  });
}

// Low-level sandbox probes and platform tests have no Core database or approval service.
async function gitOnly(roots: readonly string[], logger: Logger) {
  const git = await gitInventory(roots, 'before');
  return {
    git,
    roots,
    async finish() {
      const count = await protectNewMetadata(
        new Set(git.existing),
        await gitInventory(roots, 'after'),
      );
      if (count) logger.warn('sandbox.git_metadata_quarantined', { count });
    },
  };
}
