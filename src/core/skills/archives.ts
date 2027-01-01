import { basename, join } from 'node:path';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import { PathGrantSchema } from '@koda/contracts/schemas/path-grant';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import type { ArchiveFile } from '../storage';
import { command, type Context } from './records';
import { prepare, saveImport, Unreviewable } from './review';
import { pin, reopen, expire } from './reviews';
import { exportFiles, exportZip } from './exports';

type Service = Pick<ContextService<'skills'>, 'importStage' | 'importCommit' | 'export'>;
function local(principal: Principal) {
  if (principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
}
function invalid(): never {
  throw new KodaError('import.invalid');
}

function groups(files: ArchiveFile[], directory?: string) {
  if (directory && files.some((f) => f.name === 'SKILL.md')) return new Map([[directory, files]]);
  const groups = new Map<string, ArchiveFile[]>();
  for (const file of files) {
    const slash = file.name.indexOf('/');
    if (slash < 1) invalid();
    const root = file.name.slice(0, slash);
    const members = groups.get(root) ?? [];
    members.push({ ...file, name: file.name.slice(slash + 1) });
    groups.set(root, members);
  }
  if (groups.size > 20) throw new KodaError('import.too_large');
  return groups;
}

async function readSource(ctx: Context, grant: string, client: string) {
  if (!PathGrantSchema.safeParse(grant).success) invalid();
  if (!ctx.paths) throw new KodaError('path.grant_invalid');
  const { path, kind } = ctx.paths.redeem(grant, client);
  ctx.verifySource(path);
  const { readValidatedZip, readValidatedFolder, SKILL_ARCHIVE_LIMITS: limits } = ctx.archives;
  const folder = kind === 'directory';
  const files = folder
    ? await readValidatedFolder(path, limits)
    : await readValidatedZip(path, limits);
  const sources = folder ? [path, ...files.map((f) => join(path, f.name))] : [path];
  for (const item of sources) ctx.verifySource(item);
  return { sources, entries: groups(files, folder ? basename(path) : undefined) };
}

async function stage(ctx: Context, client: string, grant: string) {
  const { sources, entries } = await readSource(ctx, grant, client);
  const prepared: Awaited<ReturnType<typeof prepare>>[] = [];
  try {
    for (const [folder, files] of entries) {
      try {
        prepared.push(await prepare(ctx, folder, files));
      } catch (error) {
        if (!(error instanceof Unreviewable)) throw error;
        ctx.logger.warn('Skipped a skill that could not be sanitized for review.');
      }
    }
    if (!prepared.length || new Set(prepared.map((p) => p.draft.name)).size !== prepared.length)
      invalid();
    return await pin(ctx, client, sources, prepared);
  } finally {
    for (const item of prepared) item.release();
  }
}

export function createArchives(ctx: Context) {
  const service: Service = {
    async importStage({ grant }, { principal, clientId }) {
      local(principal);
      expire(ctx);
      return { value: await stage(ctx, clientId, grant), changeSeq: ctx.feed.head() };
    },
    async importCommit({ importId, picks }, { principal, clientId }) {
      local(principal);
      const pending = await reopen(ctx, importId, clientId);
      return command(ctx, (tx) => {
        const result = picks.map(({ name, placement, rename, trustScripts }) => {
          const plan = pending.plans.get(name);
          if (!plan) invalid();
          pending.plans.delete(name);
          return saveImport(
            ctx,
            tx,
            plan.draft,
            placement,
            trustScripts && !plan.secretDetected,
            rename,
          );
        });
        pending.consume(tx);
        return result;
      });
    },
    async export({ ids }, { principal }) {
      local(principal);
      const path = await exportZip(ctx, ids);
      return { value: { path }, changeSeq: ctx.feed.head() };
    },
  };
  return {
    service,
    exportFiles: (id: string) => exportFiles(ctx, id),
    prepareImport: (folder: string, files: readonly ArchiveFile[]) => prepare(ctx, folder, files),
    expire: () => expire(ctx),
  };
}
