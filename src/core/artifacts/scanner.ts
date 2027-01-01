import { join } from 'node:path';
import type { Stats } from 'node:fs';
import { isWithin } from '../workspace';
import { fileKey, forbidden, scanLocation, watchedRoot, runRoot, type Root } from './paths';
import type { ArtifactDeps, ArtifactRun, ArtifactScan, ArtifactWrite } from './ports';
import type { Registry } from './registry';
import { changed, type Catalog, type Row } from './rows';
import { tree } from './tree';

function statChanged(row: Row | undefined, file: Stats, input: ArtifactWrite) {
  if (!row || input.changedPaths) return true;
  return (
    row.size_bytes !== file.size ||
    row.mtime_ms !== Math.trunc(file.mtimeMs) ||
    row.file_key !== fileKey(file)
  );
}

export function scanner(deps: ArtifactDeps, db: Catalog, registry: Registry) {
  const rows = deps.db.conn
    .prepare(`select * from artifacts where state='present' and host_id is null and agent_id=?
 and (registered_root=? or registered_root is null)`);

  function missing(row: Row) {
    const now = deps.clock.now();
    const updated: Row = {
      ...row,
      state: 'missing',
      updated_at: now,
      state_changed_at: now,
      pending_version_until: null,
    };
    deps.db.write((tx) => {
      db.save(updated);
      changed(deps, tx, updated, 'missing');
    });
  }
  function absorb(row: Row, file: Stats, measured: boolean) {
    const delta = measured ? 0 : file.size - row.size_bytes;
    deps.db.write((tx) => {
      tx.conn
        .prepare('update artifacts set size_bytes=?,mtime_ms=?,updated_at=? where id=?')
        .run(file.size, Math.trunc(file.mtimeMs), deps.clock.now(), row.id);
      if (delta) deps.accounting.applyDelta(tx, row.agent_id, { artifacts: delta });
    });
  }
  function liveDelta(old: Row | undefined, measured: boolean, file: Stats) {
    return old && !measured ? file.size - old.size_bytes : 0;
  }
  function coalescing(deadline: number | null | undefined, runId?: string) {
    return !!deadline && deadline > deps.clock.now() && !runId;
  }
  async function reconcile(
    root: Root,
    input: ArtifactWrite,
    file: Stats,
    measured: boolean,
    old?: Row,
  ) {
    const deadline = old?.pending_version_until;
    const differs = statChanged(old, file, input);
    if (coalescing(deadline, input.runId)) {
      if (differs && old) absorb(old, file, measured);
      return false;
    }
    // A free destination can reattach the source. A tracked destination owns the overwrite.
    const replacement = old !== undefined && input.movedTo === input.path;
    if (!differs && !deadline && !replacement) return false;
    const result = await registry.observe({
      root,
      input,
      scan: !replacement,
      liveDelta: liveDelta(old, measured, file),
    });
    if (!result && old) missing(old);
    return Boolean(result);
  }
  function observedBy(run: ArtifactRun, scope: string, path: string, stat: Stats) {
    if (!run.runId) return false;
    if (!run.changedPaths) return true;
    if (!run.external && isWithin(path, join(scope, 'external'), process.platform !== 'linux'))
      return false;
    return run.changedPaths.has(path) && (!run.current || run.current(path, stat));
  }
  function discovered(
    scope: string | undefined,
    owners: readonly ArtifactRun[],
    path: string,
    agentId: string,
    stat: Stats,
  ): ArtifactWrite {
    const candidates =
      scope && isWithin(path, scope)
        ? owners.filter((run) => observedBy(run, scope, path, stat))
        : [];
    const observed = candidates.length === 1 ? candidates[0] : undefined;
    return observed
      ? { ...observed, path, agentId, author: 'agent' }
      : { path, agentId, author: 'external' };
  }
  async function scan(agentId: string, run: ArtifactRun = {}, others: readonly ArtifactRun[] = []) {
    const directory = scanLocation(deps, agentId);
    if (!directory) forbidden();
    const root = await watchedRoot(deps, directory);
    if (scanLocation(deps, agentId) !== directory) forbidden();
    const start = run.changedPaths ? runRoot(directory, run) : directory;
    const known = (rows.all(agentId, directory) as Row[]).filter((row) =>
      isWithin(row.path, start),
    );
    if (!root) {
      for (const row of known) missing(row);
      if (known.length) deps.db.write((tx) => deps.accounting.invalidate(tx, agentId));
      return { mounted: false, result: { added: 0, changed: 0, missing: known.length } };
    }
    if (deps.agents.output(agentId) !== directory) forbidden();
    return { mounted: true, result: await reconcileRoot(agentId, root, known, run, others, start) };
  }
  async function reconcileRoot(
    agentId: string,
    root: Root,
    known: Row[],
    run: ArtifactRun,
    others: readonly ArtifactRun[],
    start: string,
  ): Promise<ArtifactScan> {
    const scope = runRoot(root.path, run);
    const prior = new Map(known.map((row) => [row.path, row]));
    const moved = run.movedTo && isWithin(run.movedTo, scope) ? run.movedTo : undefined;
    // CLI runs own their scope. A native move only owns the destination it reports.
    const attribution = run.movedTo === undefined ? scope : moved;
    const owners = [run, ...others];
    const current = await tree(deps, root.path).observed([...prior.keys()], moved, start);
    if (deps.agents.output(agentId) !== root.path) forbidden();
    const forgotten = db.exclusions.filter(agentId, current, start !== root.path);
    const result = { added: 0, changed: 0, missing: 0 };
    const lost = known.filter((row) => !current.has(row.path));
    for (const row of lost) {
      missing(row);
      result.missing++;
    }
    const arrivals = [...current.keys()].some((path) => !prior.has(path));
    const measured = Boolean(lost.length || arrivals || forgotten);
    if (measured) deps.db.write((tx) => deps.accounting.invalidate(tx, agentId));
    await deps.accounting.ensureMeasured(agentId);
    for (const [path, file] of current) {
      const old = prior.get(path);

      const input = discovered(attribution, owners, path, agentId, file);
      if (await reconcile(root, input, file, measured, old)) {
        if (old) result.changed++;
        else result.added++;
      }
    }
    return result;
  }
  return { scan, missing };
}
