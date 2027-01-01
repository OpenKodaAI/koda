import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { KodaError } from '../kernel';
import { sameFiles, stageFiles } from './attachments';
import { renderSkill } from './format';
import { read, type Context, type Draft } from './records';
import { unpack } from './package';
import { append, create } from './versions';
import type { WriteTx } from '../db';

const bundle = [
  'web-research',
  'summarize-document',
  'create-document',
  'create-spreadsheet',
  'create-slides',
  'create-chart',
];
function upsert(ctx: Context, tx: WriteTx, draft: Draft) {
  const id = 'skl_builtin_' + draft.name;
  if (!tx.conn.prepare('select 1 from skills where id=?').get(id)) {
    create(ctx, tx, draft, {
      id,
      principal: 'system',
      source: 'built-in',
      target: { scope: 'global' },
    });
    return;
  }
  const row = read(ctx, id);
  if (row.scope !== 'built-in' || row.name !== draft.name) throw new KodaError('skill.invalid');
  if (!renderSkill(row).equals(renderSkill(draft)) || !sameFiles(row.files, draft.files)) {
    append(ctx, tx, row, draft, 'system');
  } else if (!row.trusted) {
    // An import trusts no script. These files are the ones of this release (L02 §5.10).
    tx.conn.prepare('update skills set scripts_trusted=1 where id=?').run(id);
  }
}

export async function seedBuiltins(ctx: Context) {
  const releases: (() => void)[] = [];
  const drafts: Draft[] = [];
  try {
    const resources = ctx.resourcesDirs.find((path) => existsSync(join(path, 'catalogue.json.gz')));
    if (!resources) throw new KodaError('skill.invalid');
    const root = join(resources, 'skills');
    const names = (await readdir(root, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    if (!bundle.every((name) => names.includes(name))) throw new KodaError('skill.invalid');
    for (const name of names) {
      const archive = await ctx.archives.readValidatedFolder(
        join(root, name),
        ctx.archives.SKILL_ARCHIVE_LIMITS,
      );
      const { content, files } = unpack(ctx, name, archive);
      if (name !== content.name) throw new KodaError('skill.invalid');
      const stage = await stageFiles(ctx, files);
      releases.push(stage.release);
      drafts.push({
        ...content,
        files: stage.files,
        trusted: true,
        author: 'built-in',
        note: null,
        runId: null,
        tainted: false,
      });
    }
    // An incomplete or corrupt release must not replace even a subset of the last known bundle.
    ctx.db.write((tx) => {
      for (const draft of drafts) upsert(ctx, tx, draft);
    });
  } catch {
    ctx.logger.warn('Skill bundle rejected. Keeping the last good versions.');
  } finally {
    for (const release of releases) release();
  }
}
