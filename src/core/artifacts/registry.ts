import type { Stats } from 'node:fs';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import { isId } from '@koda/contracts/ids';
import { KodaError } from '../kernel';
import { fingerprintOf } from '../workspace';
import type { Converters } from './derive';
import { inspectFile } from './office';
import { classify } from './file-types';
import { stream } from './io';
import { fileKey, forbidden, proof, recheck, rootFor, withFile, type Root } from './paths';
import type { ArtifactDeps, ArtifactFile, ArtifactWrite } from './ports';
import { changed, type Catalog, type Row, type Version } from './rows';
import { enforceCap, recordCopy, remember, RETENTION_MS } from './versions';

const WINDOW = 60_000;
const MOVE_MS = 5_000;
interface Registration {
  root: Root;
  input: ArtifactWrite;
  previous?: Row | undefined;
  scan?: boolean;
  liveDelta?: number;
  restore?: boolean;
  check?: () => void;
}

function label(input: ArtifactWrite, origin?: string, task?: string) {
  return (task ?? input.conversationLabel ?? origin ?? '').slice(0, 512);
}
function initial(deps: ArtifactDeps, input: ArtifactWrite, now: number) {
  if (!isId('agt', input.agentId)) forbidden();
  const task = input.external ? undefined : input.task;
  const origin = task?.id ?? input.conversationId;
  return {
    id: deps.ids.next('art'),
    agent_id: input.agentId,
    origin_kind: task ? ('task' as const) : origin ? ('conversation' as const) : null,
    origin_id: origin ?? null,
    origin_label: label(input, origin, task?.label),
    run_id: input.runId ?? null,
    host_id: null,
    mirror_session_id: null,
    created_at: now,
  };
}

function missingMatch(deps: ArtifactDeps, input: ArtifactWrite, key: string | null, hash: string) {
  const now = deps.clock.now();
  return deps.db.conn
    .prepare(
      `select * from artifacts where agent_id=? and host_id is null and state='missing'
   and state_changed_at>? and ((file_key=? and state_changed_at>=?) or content_hash=?)
   order by (file_key=? and state_changed_at>=?) desc,state_changed_at desc,id limit 1`,
    )
    .get(input.agentId, now - RETENTION_MS, key, now - MOVE_MS, hash, key, now - MOVE_MS) as
    Row | undefined;
}

function version(row: Row, registration: Registration, blobId: string | null): Version {
  return {
    artifact_id: row.id,
    version: row.current_version,
    blob_id: blobId,
    size_bytes: row.size_bytes,
    content_hash: row.content_hash,
    author: registration.input.author,
    run_id: registration.input.runId ?? null,
    created_at: row.updated_at,
    remote_blob_id: null,
  };
}

export function bindLocation(deps: ArtifactDeps, row: Row, root: Root) {
  row.registered_root = root.path;
  row.registered_root_key = root.key;
  row.registered_proof = deps.authority.issue(proof(row, root));
}

function opensWindow(scan: boolean, updating: boolean, closing: boolean, add: boolean) {
  return scan && updating && !closing && add;
}
function writePlan(previous: Row | undefined, hash: string, scan: boolean, now: number) {
  const updating = previous?.state === 'present';
  const closing = scan && updating && previous.pending_version_until !== null;
  const add = !scan || previous?.content_hash !== hash;
  const current = previous?.current_version ?? 0;
  return {
    add,
    current_version: current + Number(add && !closing),
    pending_version_until: opensWindow(scan, updating, closing, add) ? now + WINDOW : null,
  };
}

function announceChange(
  deps: ArtifactDeps,
  tx: Parameters<typeof changed>[1],
  row: Row,
  previous: Row | undefined,
  reg: Registration,
  copy: boolean,
) {
  if (!previous) changed(deps, tx, row, 'created');
  else if (reg.restore) changed(deps, tx, row, 'restored');
  else if (previous.path !== row.path || !copy) changed(deps, tx, row, 'moved');
  else changed(deps, tx, row, { author: reg.input.author });
}
function announce(
  deps: ArtifactDeps,
  db: Catalog,
  row: Row,
  previous: Row | undefined,
  reg: Registration,
  copy: boolean,
) {
  const pruned = new Set<string>();
  const commit = (tx: Parameters<typeof changed>[1], id: string | null) => {
    reg.check?.();
    const agent = row.agent_id;
    if (!reg.previous && deps.agents.output(agent) !== reg.root.path) forbidden();
    db.save(row);
    let delta = reg.liveDelta ?? 0;
    if (copy) delta += remember(deps, db, tx, row, version(row, reg, id), pruned);
    if (delta) deps.accounting.applyDelta(tx, agent, { artifacts: delta });
    if (previous?.state !== 'present') enforceCap(deps, db, tx, row);
    announceChange(deps, tx, row, previous, reg, copy);
  };
  return { commit, pruned };
}

async function* verifiedStream(deps: ArtifactDeps, file: ArtifactFile, row: Row) {
  yield* stream(file);
  await recheck(deps, file, row.content_hash);
}

function recheckObservation(reg: Registration, stat: Stats): Registration {
  const { input } = reg;
  if (!input.current || input.current(input.path, stat)) return reg;
  return { ...reg, input: { path: input.path, agentId: input.agentId, author: 'external' } };
}

export function registry(deps: ArtifactDeps, db: Catalog, convert: Converters) {
  const present = deps.db.conn.prepare("select * from artifacts where state='present' and path=?");
  const byPath = (path: string) => present.get(path) as Row | undefined;
  async function observe(source: Registration) {
    const { input: request, root } = source;
    const previous = source.previous ?? byPath(request.path);
    if (previous && previous.agent_id !== request.agentId) forbidden();
    return withFile(deps, root.path, request.path, async (file) => {
      const reg = recheckObservation(source, file.stat);
      const { input } = reg;
      const title = basename(input.path);
      const sniff = await inspectFile(deps, file, title);
      const type = classify(title, sniff.mime);
      if (!type) return null;
      const hash = await fingerprintOf(file.fh);
      const key = fileKey(file.stat);
      const old = previous ?? missingMatch(deps, input, key, hash);
      const info = await convert.metadata(file, type, hash, sniff.archive);
      const now = deps.clock.now();
      const plan = writePlan(old, hash, Boolean(reg.scan), now);
      const row: Row = {
        ...(old ?? initial(deps, input, now)),
        ...type,
        ...info,
        title,
        path: input.path,
        summary: (input.summary ?? info.search_text.slice(0, 200)).slice(0, 4096),
        size_bytes: file.stat.size,
        content_hash: hash,
        file_key: key,
        mtime_ms: Math.trunc(file.stat.mtimeMs),
        current_version: plan.current_version,
        state: 'present',
        state_changed_at: now,
        updated_at: now,
        pending_version_until: plan.pending_version_until,
        registered_root: null,
        registered_root_key: null,
        registered_proof: null,
      };
      await recheck(deps, file, hash);
      const fresh = await rootFor(deps, input.agentId, reg.previous);
      if (fresh.key !== root.key || fresh.path !== root.path) forbidden();
      bindLocation(deps, row, root);
      const { commit, pruned } = announce(deps, db, row, old, reg, plan.add);
      if (plan.add)
        await recordCopy(
          deps,
          row,
          sniff.mime,
          () => Readable.from(verifiedStream(deps, file, row), { objectMode: false }),
          commit,
        );
      else deps.db.write((tx) => commit(tx, null));
      if (input.runId && deps.taint.tainted(input.runId))
        deps.taint.markFile(file.real, hash, input.runId);
      for (const blob of pruned) await deps.blobs.dropPrunedVersion(blob);
      return db.view(row);
    });
  }
  async function required(reg: Registration) {
    const result = await observe(reg);
    if (!result) throw new KodaError('artifact.path_forbidden');
    return result;
  }
  return { observe, byPath, required };
}
export type Registry = ReturnType<typeof registry>;
