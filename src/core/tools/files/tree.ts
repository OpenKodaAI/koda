import * as z from 'zod';
import { KodaError } from '../../kernel';
import { changeOutput } from './output';
import { defineTool } from '../registry/spec';
import { FILE_BASE, resolveFor, type FileToolDeps } from './common';

/** `move_path` and `delete_path` (L08 §5.10; AC 9). */

const MoveInput = z
  .object({
    from: z.string().min(1).max(4096),
    to: z.string().min(1).max(4096),
    overwrite: z.boolean().default(false),
  })
  .strict();

export function movePathTool(deps: FileToolDeps) {
  return defineTool<z.infer<typeof MoveInput>, { from: string; to: string }>({
    ...FILE_BASE,
    name: 'move_path',
    description: 'Move or rename a file or directory. Both ends must be inside the write scope.',
    input: MoveInput,
    classes: ['write'],
    taints: false,
    concurrency: 'serial',
    view: {
      kind: 'edit',
      labelKey: 'tool.label.edited',
      activityKey: 'tool.activity.editing',
      target: (i) => `${i.from} → ${i.to}`,
    },
    async execute(input, ctx) {
      const from = await resolveFor(ctx, input.from, 'write');
      const to = await resolveFor(ctx, input.to, 'write');
      const cp = ctx.scope.checkpoints;
      const ws = ctx.scope.workspace;
      const change = {
        from: { path: from.real, stat: await ws.lstat(from.real) },
        to: { path: to.real, stat: await ws.lstat(to.real) },
      };
      await changeOutput(deps, ctx, change, {
        async before() {
          await cp?.before(ctx.runId, from.real);
          await cp?.before(ctx.runId, to.real);
        },
        mutate: () => ws.move(from.real, to.real, { overwrite: input.overwrite }),
        async after() {
          await deps.taint.pathMoved?.({
            runId: ctx.runId,
            from: from.real,
            to: to.real,
            workspace: ws,
          });
          await cp?.after(ctx.runId, from.real);
          await cp?.after(ctx.runId, to.real);
        },
      });
      return { output: { from: input.from, to: input.to } };
    },
  });
}

const DeleteInput = z
  .object({ path: z.string().min(1).max(4096), recursive: z.boolean().default(false) })
  .strict();

/** Moves to `<data>/trash/<runId>/` (purged after `tools.trashRetentionDays`, default 7). */
export function deletePathTool(deps: FileToolDeps) {
  return defineTool<z.infer<typeof DeleteInput>, { path: string; trashed: string; count: number }>({
    ...FILE_BASE,
    name: 'delete_path',
    description:
      'Delete a file or directory by moving it to the trash (recoverable for 7 days). A non-empty directory needs recursive: true.',
    input: DeleteInput,
    classes: ['write', 'delete'],
    taints: false,
    concurrency: 'serial',
    view: {
      kind: 'delete',
      labelKey: 'tool.label.deleted',
      activityKey: 'tool.activity.deleting',
      target: (i) => i.path,
    },
    async execute(input, ctx) {
      const { real } = await resolveFor(ctx, input.path, 'write');
      const ws = ctx.scope.workspace;
      const stat = await ws.lstat(real);
      if (!stat) throw new KodaError('fs.not_found', { params: { path: input.path } });
      if (stat.kind === 'dir' && !input.recursive) {
        const page = await ws.listDir(real, { depth: 1, hidden: true, limit: 1 });
        if (page.items.length > 0) {
          throw new KodaError('tool.invalid_input', {
            params: { reason: 'not_empty' },
            detail: 'directory is not empty; pass recursive: true',
          });
        }
      }
      const { trashPath, count } = await changeOutput(
        deps,
        ctx,
        { from: { path: real, stat } },
        {
          async before() {
            await ctx.scope.checkpoints?.before(ctx.runId, real);
          },
          mutate: () => ws.moveToTrash(real, ctx.runId),
          async after() {
            await ctx.scope.checkpoints?.after(ctx.runId, real);
          },
        },
      );
      return { output: { path: input.path, trashed: trashPath, count } };
    },
  });
}
