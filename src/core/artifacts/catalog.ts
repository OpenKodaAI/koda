import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import { isWithin } from '../workspace';
import { converters } from './derive';
import { classify } from './file-types';
import { atomicWrite, existing } from './io';
import {
  confined,
  directories,
  forbidden,
  readBytes,
  relativePath,
  rootFor,
  runRoot,
  withFile,
  type Root,
} from './paths';
import type {
  ArtifactCreate,
  ArtifactDeps,
  ArtifactFile,
  ArtifactRun,
  ArtifactWrite,
} from './ports';
import { createPreviewWorker } from './preview';
import { registry } from './registry';
import { database, type Row } from './rows';
import { scanner } from './scanner';
import { tree } from './tree';
import { reserve } from './versions';

export function catalog(deps: ArtifactDeps) {
  const db = database(deps);
  const worker = createPreviewWorker(deps);
  const convert = converters(deps, worker);
  const tracked = registry(deps, db, convert);
  const scans = scanner(deps, db, tracked);
  const lock = <T>(agentId: string, run: () => Promise<T>) =>
    deps.mutex.run('artifacts:' + agentId, run);
  function accessible(id: string, principal: Principal, access: 'read' | 'write' = 'read') {
    const row = db.get(id);
    deps.agents.assertAccess(row.agent_id, principal, access);
    return row;
  }
  function forRun(agentId: string, run: ArtifactRun) {
    const path = deps.agents.output(agentId);
    if (!path) forbidden();
    const scope = runRoot(path, run);
    const rows = deps.db.conn
      .prepare(
        "select * from artifacts where agent_id=? and state='present' and host_id is null order by updated_at desc",
      )
      .all(agentId) as Row[];
    return rows
      .filter(
        (row) =>
          isWithin(row.path, scope) &&
          (!run.external ||
            (row.origin_kind === 'conversation' && row.origin_id === run.conversationId)),
      )
      .map(db.view);
  }
  async function target(input: ArtifactWrite) {
    const root = await rootFor(deps, input.agentId);
    const scope = runRoot(root.path, input);
    // Resolve only the signed spelling of the root. Resolving a caller's path would follow links.
    const alias =
      input.author === 'user' && !input.external
        ? deps.agents.configuredOutput?.(input.agentId)
        : undefined;
    const base = alias && isAbsolute(input.path) && isWithin(input.path, alias) ? alias : scope;
    const name = isAbsolute(input.path) ? relativePath(base, input.path) : input.path;
    const path = confined(scope, name);
    if (!(await tree(deps, root.path).allowed(path))) forbidden();
    return { root, path };
  }
  async function register(input: ArtifactWrite, explicit = false, check?: () => void) {
    let use;
    try {
      use = await target(input);
    } catch (error) {
      if (!explicit && error instanceof KodaError && error.code === 'artifact.path_forbidden')
        return null;
      throw error;
    }
    const old = tracked.byPath(use.path);
    const { agentId } = input;
    if (!old) deps.db.write((tx) => deps.accounting.invalidate(tx, agentId));
    await deps.accounting.ensureMeasured(agentId);
    const reg = {
      root: use.root,
      input: { ...input, path: use.path },
      ...(check ? { check } : {}),
    };
    return explicit ? tracked.required(reg) : tracked.observe(reg);
  }
  async function write(
    input: ArtifactCreate,
    root: Root,
    path: string,
    source: Uint8Array | ArtifactFile,
  ) {
    const size = 'fh' in source ? source.stat.size : source.length;
    const header = 'fh' in source ? await readBytes(source, 8193) : source.subarray(0, 8193);
    const probe = await deps.media.probe(header, basename(path));
    if (!classify(path, probe.mime)) forbidden();
    const before = await existing(deps, root.path, path);
    const delta = size - (before?.stat.size ?? 0);
    await deps.accounting.ensureMeasured(input.agentId);
    const lease = reserve(deps, input.agentId, Math.max(0, delta));
    try {
      const parent = relative(root.path, dirname(path));
      if (parent) await directories(deps, root.path, parent.split(sep));
      if (deps.agents.output(input.agentId) !== root.path) forbidden();
      await atomicWrite(deps, root.path, path, source, before);
      return await tracked.required({
        root,
        input: { ...input, path, author: 'agent' },
        liveDelta: delta,
      });
    } finally {
      lease.release();
    }
  }
  async function create(input: ArtifactCreate) {
    if ((input.fromPath === undefined) === (input.content === undefined))
      throw new KodaError('tool.invalid_input');
    const { root, path } = await target({ ...input, author: 'agent' });
    if (!input.fromPath) return write(input, root, path, Buffer.from(input.content ?? ''));
    const scope = runRoot(root.path, input);
    const source = confined(
      scope,
      isAbsolute(input.fromPath) ? relativePath(scope, input.fromPath) : input.fromPath,
    );
    if (!(await tree(deps, root.path).allowed(source))) forbidden();
    return withFile(deps, root.path, source, (file) => write(input, root, path, file));
  }
  async function track(agentId: string, path: string, principal: Principal) {
    const check = () => deps.agents.assertAccess(agentId, principal, 'write');
    check();
    try {
      const result = await register({ agentId, path, author: 'user' }, true, check);
      if (!result) forbidden();
      return result;
    } catch (error) {
      if (error instanceof KodaError && error.code === 'rpc.forbidden') throw error;
      return forbidden();
    }
  }
  return {
    db,
    convert,
    worker,
    tracked,
    scans,
    lock,
    accessible,
    forRun,
    track,
    create: (input: ArtifactCreate) => lock(input.agentId, () => create(input)),
    register: (input: ArtifactWrite) => lock(input.agentId, () => register(input)),
    scan: (id: string, run?: ArtifactRun, others?: readonly ArtifactRun[]) =>
      lock(id, () => scans.scan(id, run, others)),
  };
}
export type ArtifactCatalog = ReturnType<typeof catalog>;
