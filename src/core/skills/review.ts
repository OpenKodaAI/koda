import type { ReviewSkill, SkillPlacement } from '@koda/contracts/entities/skills';
import { KodaError } from '../kernel';
import type { ArchiveFile } from '../storage';
import { stageFiles } from './attachments';
import { unique } from './changes';
import { reviewFile, utf8 } from './files';
import { MAX_SOURCE } from './format';
import { unpack } from './package';
import { view } from './queries';
import { create } from './versions';
import { event, taken, type Context, type Draft } from './records';
import type { WriteTx } from '../db';
import type { SkillImport } from './ports';

export class Unreviewable extends KodaError {
  constructor() {
    super('import.invalid');
  }
}

function ensureClear(ctx: Pick<Context, 'redact'>, value: string) {
  if (ctx.redact(value) !== value) throw new Unreviewable();
}

/** Only a losslessly decoded and fully redacted file may replace the original. */
export function sanitize(ctx: Pick<Context, 'redact'>, file: ArchiveFile) {
  ensureClear(ctx, file.name);
  const text = utf8(file.bytes);
  if (text === undefined) {
    for (const offset of [0, 1]) ensureClear(ctx, file.bytes.subarray(offset).toString('utf16le'));
    ensureClear(ctx, file.bytes.toString('utf8'));
    return file;
  }
  const safe = ctx.redact(text);
  if (text === safe) return file;
  ensureClear(ctx, safe);
  return { ...file, bytes: Buffer.from(safe) };
}

function compact(file: ArchiveFile) {
  const info = reviewFile(file);
  if (info.text === undefined || file.bytes.length <= MAX_SOURCE / 50) return info;
  delete info.text;
  return { ...info, textBlobId: 'blb_' + info.sha256 };
}

function checkedPackage(ctx: Context, folder: string, safe: ArchiveFile[], redacted: boolean) {
  try {
    return unpack(ctx, folder, safe);
  } catch (error) {
    if (redacted) throw new Unreviewable();
    throw error;
  }
}

export function saveImport(
  ctx: Context,
  tx: WriteTx,
  draft: Draft,
  target: SkillPlacement,
  trusted: boolean,
  rename?: string,
) {
  const row = create(
    ctx,
    tx,
    { ...draft, name: rename ?? draft.name, trusted, author: 'import' },
    { principal: 'local-desktop', target, source: 'imported' },
  );
  event(ctx, tx, 'local-desktop', 'skill.imported', row);
  return view(ctx, row);
}

export async function prepare(
  ctx: Context,
  folder: string,
  source: readonly ArchiveFile[],
): Promise<SkillImport & { draft: Draft }> {
  ensureClear(ctx, folder);
  const safe = source.map((file) => sanitize(ctx, file));
  const secretDetected = safe.some((file, i) => file !== source[i]);
  const { content, files } = checkedPackage(ctx, folder, safe, secretDetected);
  const target = { scope: 'global' } as const;
  const { extra, ...fields } = content;
  const review: ReviewSkill = {
    ...fields,
    files: files.map(compact),
    secretDetected,
    ...(taken(ctx, content.name, target)
      ? { suggestedName: unique(ctx, content.name, target) }
      : {}),
  };
  const stage = await stageFiles(ctx, files);
  const draft: Draft = {
    ...fields,
    files: stage.files,
    extra,
    author: 'import',
    tainted: false,
    trusted: false,
    runId: null,
    note: null,
  };
  let live = true;
  return {
    review,
    draft,
    commit(tx, target, trust, rename) {
      if (!live) throw new KodaError('import.expired');
      return saveImport(ctx, tx, draft, target, trust && !secretDetected, rename);
    },
    release() {
      if (live) {
        stage.release();
        live = false;
      }
    },
  };
}
