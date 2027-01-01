import * as z from 'zod';
import { KodaError } from '../../kernel';
import { changeOutput } from './output';
import { rulesOf, sha256Hex, type WorkspaceStat } from '../../workspace';
import { defineTool, type ToolCtx } from '../registry/spec';
import {
  FILE_BASE,
  lineCount,
  looksBinary,
  resolveFor,
  tooLarge,
  utf8,
  type FileToolDeps,
  recordWrite,
} from './common';

/** `write_file` and `edit_file` (L08 §5.10; AC 7, AC 8). */

export const MAX_WRITE_BYTES = 10 * 1024 * 1024;

const EDIT_VIEW = { labelKey: 'tool.label.edited', activityKey: 'tool.activity.editing' };

const WriteInput = z
  .object({
    path: z.string().min(1).max(4096),
    content: z.string(),
    create_dirs: z.boolean().default(false),
  })
  .strict();

async function mkdirs(ctx: ToolCtx, dir: string) {
  const ws = ctx.scope.workspace;
  const missing: string[] = [];
  let cur = dir;
  while ((await ws.lstat(cur)) === null) {
    missing.unshift(cur);
    const up = rulesOf(cur).dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  for (const d of missing) await ws.mkdir(d);
}

async function persist(
  deps: FileToolDeps,
  ctx: ToolCtx,
  real: string,
  stat: WorkspaceStat | null,
  bytes: Uint8Array,
  options: { createDirs?: boolean; expectedHash?: string },
) {
  const expect = options.expectedHash
    ? { expectSha256: options.expectedHash }
    : stat
      ? { expectMtimeMs: stat.mtimeMs }
      : {};
  await changeOutput(
    deps,
    ctx,
    { to: { path: real, stat }, bytes: bytes.length },
    {
      async before() {
        if (!stat && options.createDirs) await mkdirs(ctx, rulesOf(real).dirname(real));
        await ctx.scope.checkpoints?.before(ctx.runId, real);
      },
      mutate: () => ctx.scope.workspace.writeFileAtomic(real, bytes, expect),
      async after(written) {
        recordWrite(deps, ctx, real, bytes);
        // A current read stays current across this agent's edit.
        const readAt = deps.ledger.readAt(ctx.sessionId, real);
        if (!stat || !options.expectedHash || (readAt !== null && readAt >= stat.mtimeMs))
          deps.ledger.record(ctx.sessionId, real, written.mtimeMs);
        await ctx.scope.checkpoints?.after(ctx.runId, real);
      },
    },
  );
}

export function writeFileTool(deps: FileToolDeps) {
  return defineTool<z.infer<typeof WriteInput>, { path: string; bytes: number; created: boolean }>({
    ...FILE_BASE,
    name: 'write_file',
    description:
      'Create or overwrite a file with the given content (max 10 MB). Overwriting needs a read_file of the file after its last change.',
    input: WriteInput,
    classes: ['write'],
    taints: false,
    concurrency: 'serial',
    view: { kind: 'edit', ...EDIT_VIEW, target: (i) => i.path },
    async execute(input, ctx) {
      const bytes = utf8.encode(input.content);
      if (bytes.length > MAX_WRITE_BYTES) throw tooLarge(`${bytes.length} bytes`);
      const { real } = await resolveFor(ctx, input.path, 'write');
      const ws = ctx.scope.workspace;
      const stat = await ws.lstat(real);
      let previous = '';
      if (stat) {
        const readAt = deps.ledger.readAt(ctx.sessionId, real);
        if (readAt === null || readAt < stat.mtimeMs) {
          throw new KodaError('tool.stale_file', { params: { path: input.path } });
        }
        const old = await ws.readFile(real);
        previous = looksBinary(old) ? '' : new TextDecoder().decode(old);
      }
      await persist(deps, ctx, real, stat, bytes, { createDirs: input.create_dirs });
      const created = stat === null;
      return {
        output: { path: input.path, bytes: bytes.length, created },
        viewKind: created ? 'create' : 'edit',
        added: lineCount(input.content),
        ...(created ? {} : { removed: lineCount(previous) }),
      };
    },
  });
}

const EditInput = z
  .object({
    path: z.string().min(1).max(4096),
    edits: z
      .array(
        z
          .object({
            old_string: z.string().min(1),
            new_string: z.string(),
            replace_all: z.boolean().default(false),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

function occurrences(text: string, needle: string): number {
  let count = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
    count += 1;
  }
  return count;
}

/** Applies every edit in memory; any failure leaves the file untouched (atomic). */
export function applyEdits(text: string, edits: z.infer<typeof EditInput>['edits']) {
  let out = text;
  let added = 0;
  let removed = 0;
  const hunks: string[] = [];
  edits.forEach((e, i) => {
    const n = occurrences(out, e.old_string);
    if (n === 0) throw new KodaError('tool.edit_no_match', { params: { edit: i + 1 } });
    if (n > 1 && !e.replace_all) {
      throw new KodaError('tool.edit_not_unique', { params: { edit: i + 1, count: n } });
    }
    out = e.replace_all
      ? out.split(e.old_string).join(e.new_string)
      : out.replace(e.old_string, () => e.new_string);
    const times = e.replace_all ? n : 1;
    removed += lineCount(e.old_string) * times;
    added += lineCount(e.new_string) * times;
    hunks.push(
      [
        ...e.old_string.split('\n').map((l) => `-${l}`),
        ...e.new_string.split('\n').map((l) => `+${l}`),
      ].join('\n'),
    );
  });
  return { text: out, added, removed, diff: hunks.join('\n@@\n') };
}

export function editFileTool(deps: FileToolDeps) {
  return defineTool<
    z.infer<typeof EditInput>,
    { path: string; added: number; removed: number; diff: string }
  >({
    ...FILE_BASE,
    name: 'edit_file',
    description:
      'Replace exact text in a file. Each old_string must occur exactly once unless replace_all is set; all edits apply together or not at all.',
    input: EditInput,
    classes: ['write'],
    taints: false,
    concurrency: 'serial',
    view: { kind: 'edit', ...EDIT_VIEW, target: (i) => i.path },
    async execute(input, ctx) {
      const { real } = await resolveFor(ctx, input.path, 'write');
      const ws = ctx.scope.workspace;
      const before = await ws.lstat(real);
      if (!before) throw new KodaError('fs.not_found', { params: { path: input.path } });
      // A regular file only, and never more than can be written back (adv-m3 tools #8).
      if (before.kind !== 'file') {
        throw new KodaError('tool.invalid_input', { detail: 'not a regular file' });
      }
      if (before.size > MAX_WRITE_BYTES) throw tooLarge(`${before.size} bytes`);
      const bytes = await ws.readFile(real);
      if (looksBinary(bytes))
        throw new KodaError('tool.binary_file', { params: { path: input.path } });
      const result = applyEdits(new TextDecoder().decode(bytes), input.edits);
      const next = utf8.encode(result.text);
      if (next.length > MAX_WRITE_BYTES) throw tooLarge(`${next.length} bytes`);
      await persist(deps, ctx, real, before, next, { expectedHash: sha256Hex(bytes) });
      return {
        output: {
          path: input.path,
          added: result.added,
          removed: result.removed,
          diff: result.diff,
        },
        added: result.added,
        removed: result.removed,
      };
    },
  });
}
