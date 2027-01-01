import {
  reserveArtifactSpace,
  runRoot,
  type ArtifactDeps,
  type ArtifactsModule,
} from '../../artifacts';
import type { Db } from '../../db';
import { KodaError } from '../../kernel';
import { isWithin, type WorkspaceStat } from '../../workspace';
import { artifactRun } from '../context/run';
import type { ToolCtx } from '../registry/spec';
import { assertEntry, type FileToolDeps } from './common';

export interface OutputOwner {
  db: Db;
  accounting: ArtifactDeps['accounting'];
  artifacts: Pick<ArtifactsModule, 'register' | 'scan'>;
  outputDir(agentId: string): string | null | undefined;
}

type Entry = { path: string; stat: WorkspaceStat | null };
interface Change {
  from?: Entry;
  to?: Entry;
  bytes?: number;
}

function signedRoot(owner: OutputOwner, ctx: ToolCtx) {
  const base = owner.outputDir(ctx.agentId);
  if (!base) throw new KodaError('guardrail.denied');
  const run = artifactRun(owner.db, ctx);
  return { root: runRoot(base, run), run };
}

async function measure(ctx: ToolCtx, entry: Entry | undefined) {
  if (!entry?.stat) return 0;
  if (entry.stat.kind === 'dir') return ctx.scope.workspace.measureTree(entry.path, ctx.signal);
  return entry.stat.kind === 'file' ? entry.stat.size : 0;
}

function reserve(owner: OutputOwner, agentId: string, growth: number) {
  try {
    return reserveArtifactSpace(owner, agentId, growth);
  } catch (error) {
    if (
      error instanceof KodaError &&
      ['storage.quota_exceeded', 'storage.workspace_full', 'storage.disk_full'].includes(error.code)
    )
      throw new KodaError('guardrail.storage_full');
    throw error;
  }
}

function classify(owner: OutputOwner, ctx: ToolCtx, change: Change) {
  const { root, run } = signedRoot(owner, ctx);
  const inOutput = (entry: Entry | undefined) =>
    !!entry && isWithin(entry.path, root, ctx.scope.workspace.platform !== 'linux');
  const from = inOutput(change.from);
  const to = inOutput(change.to);
  if (run.external && ((change.from && !from) || (change.to && !to)))
    throw new KodaError('guardrail.denied');
  return { root, run, from, to };
}
type Target = ReturnType<typeof classify>;

async function growth(ctx: ToolCtx, target: Target, change: Change) {
  const moved = await measure(ctx, change.from);
  const removed = target.to ? await measure(ctx, change.to) : 0;
  return (target.to ? (change.bytes ?? moved) - removed : 0) - (target.from ? moved : 0);
}

async function complete(owner: OutputOwner, ctx: ToolCtx, target: Target, change: Change) {
  // First-time registration can recount the entire output. No reservation may outlive settlement.
  const folder = change.from?.stat?.kind === 'dir';
  if (target.to && change.to && (target.from || folder)) {
    // The scanner must see the source disappear before trying to associate the destination.
    await owner.artifacts.scan(ctx.agentId, { ...target.run, movedTo: change.to.path });
    return;
  }
  if (target.to && change.to) {
    await owner.artifacts.register({
      ...target.run,
      agentId: ctx.agentId,
      path: change.to.path,
      author: 'agent',
    });
  }
  if (target.from) await owner.artifacts.scan(ctx.agentId);
}

interface Operation<T> {
  before(): Promise<void>;
  mutate(): Promise<T>;
  after(value: T): Promise<void>;
}

async function commit<T>(
  owner: OutputOwner,
  ctx: ToolCtx,
  target: Target,
  change: Change,
  operation: Operation<T>,
) {
  await owner.accounting.ensureMeasured(ctx.agentId);
  const delta = await growth(ctx, target, change);
  const recheck = () => {
    if (signedRoot(owner, ctx).root !== target.root) throw new KodaError('guardrail.denied');
  };
  recheck();
  const lease = reserve(owner, ctx.agentId, Math.max(0, delta));
  try {
    await operation.before();
    for (const entry of [change.from, change.to]) if (entry) await assertEntry(ctx, entry);
    recheck();
    const value = await operation.mutate();
    owner.db.write((tx) => owner.accounting.applyDelta(tx, ctx.agentId, { artifacts: delta }));
    return value;
  } finally {
    lease.release();
  }
}

export async function changeOutput<T>(
  deps: FileToolDeps,
  ctx: ToolCtx,
  change: Change,
  operation: Operation<T>,
) {
  const owner = deps.output?.();
  const target = owner && classify(owner, ctx, change);
  if (!owner || !target || (!target.from && !target.to)) {
    await operation.before();
    ctx.signal.throwIfAborted();
    const value = await operation.mutate();
    await operation.after(value);
    return value;
  }
  const value = await commit(owner, ctx, target, change, operation);
  try {
    await operation.after(value);
  } finally {
    await complete(owner, ctx, target, change);
  }
  return value;
}
