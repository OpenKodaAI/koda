import { lstatSync, renameSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { SkillDetail } from '@koda/contracts/entities/skills';
import { idSchema } from '@koda/contracts/schemas/ids';
import { publishEvent } from '../db';
import { KodaError, toIso } from '../kernel';
import { stageFiles } from './attachments';
import { authenticate, directoryKey, seal } from './cli-ownership';
import { editRoot, owned } from './cli-root';
import { drop, type Checkout } from './cli-store';
import { tree } from './cli-tree';
import { unsafe } from './disk';
import { hash } from './files';
import { unpack } from './package';
import { view } from './queries';
import { command, editable, read, type Context } from './records';
import { sanitize } from './review';
import { append } from './versions';

export interface Reader {
  agentId: string;
  sessionId: string;
  hostId?: string;
}
export function retire(ctx: Context, item: Checkout) {
  const name = owned(ctx, item.root, item.dir);
  const dir = editRoot(ctx, item.root);
  const preferred = join(dir, name + '.external-' + ctx.clock.now());
  const path = lstatSync(preferred, { throwIfNoEntry: false })
    ? preferred + '-' + ctx.ids.ulid()
    : preferred;
  const source = directoryKey(item.dir);
  const destination = directoryKey(dir);
  authenticate(ctx, 'checkout', item);
  if (directoryKey(item.dir) !== source || directoryKey(dir) !== destination) unsafe();
  if (lstatSync(path, { throwIfNoEntry: false })) unsafe();
  renameSync(item.dir, path);
  return path;
}

export function preserve(
  ctx: Context,
  item: Checkout,
  dir: string,
  digest: string,
  readers: Reader[],
) {
  const { root, skillId, version } = item;
  const host = readers.find((r) => r.hostId)?.hostId;
  const edit = { ...item, dir, treeHash: digest };
  authenticate(ctx, 'checkout', item, dir);
  const proof = seal(ctx, 'edit', edit, dir);
  authenticate(ctx, 'checkout', item, dir);
  authenticate(ctx, 'edit', { ...edit, proof });
  ctx.db.write((tx) => {
    tx.conn
      .prepare(
        `insert into skill_external_edits(root,skill_id,dir,tree_hash,version,detected_at,proof)
    values(?,?,?,?,?,?,?)`,
      )
      .run(root, skillId, dir, digest, version, ctx.clock.now(), proof);
    const { agentId } = read(ctx, skillId, undefined, true);
    publishEvent(
      ctx,
      tx,
      'skill.external_edit_detected',
      'system',
      {
        root,
        skillId,
        ...(agentId ? { agentId } : {}),
        ...(host ? { hostId: idSchema('hst').parse(host) } : {}),
      },
      { entityKind: 'skill', entityId: skillId },
    );
    for (const r of readers) ctx.cli?.taint(tx, r.sessionId, skillId, r.agentId);
    drop(tx, item);
    ctx.feed.append(tx, [{ topic: 'skills', entityId: skillId, op: 'upsert' }]);
  });
}

/** The edits that wait, one for each folder: the next one follows after an answer. */
export function externalEdits(ctx: Context, id: string): SkillDetail['externalEdits'] {
  const rows = ctx.db.conn
    .prepare(
      `select root,version,detected_at at from skill_external_edits where skill_id=?
  order by detected_at, rowid`,
    )
    .all(id) as { root: string; version: number; at: number }[];
  const first = new Map<string, (typeof rows)[number]>();
  for (const row of rows) if (!first.has(row.root)) first.set(row.root, row);
  return [...first.values()]
    .slice(0, 50)
    .map(({ root, version, at }) => ({ root, version, detectedAt: toIso(at) }));
}

type Edit = Omit<Checkout, 'refs'>;
function selected(ctx: Context, root: string, id: string): Edit {
  const edit = ctx.db.conn
    .prepare(
      `select *,skill_id skillId,tree_hash treeHash
  from skill_external_edits where root=? and skill_id=? order by detected_at, rowid limit 1`,
    )
    .get(root, id) as Edit | undefined;
  if (!edit) throw new KodaError('skill.not_found');
  const name = basename(edit.dir);
  if (!/^koda-[a-z0-9-]+\.external-\d+(-[0-9A-Z]+)?$/.test(name)) unsafe();
  if (join(editRoot(ctx, root), name) !== edit.dir) unsafe();
  return edit;
}

async function verify(ctx: Context, e: Edit) {
  authenticate(ctx, 'edit', e);
  ctx.verifySource(e.dir);
  const { files, digest } = await tree(ctx, e.dir);
  authenticate(ctx, 'edit', e);
  if (digest !== e.treeHash) throw new KodaError('db.conflict');
  for (const file of files) {
    const path = join(e.dir, file.name);
    ctx.verifySource(path);
    if (!ctx.cli?.reviewed(path, hash(file.bytes))) throw new KodaError('guardrail.denied');
    if (sanitize(ctx, file) !== file) throw new KodaError('import.invalid');
  }
  return files;
}

export async function resolveEdit(ctx: Context, root: string, id: string, accept: boolean) {
  const e = selected(ctx, root, id);
  const consume = () => {
    const changed = ctx.db.conn
      .prepare('delete from skill_external_edits where root=? and skill_id=? and dir=?')
      .run(root, id, e.dir);
    if (!changed.changes) throw new KodaError('db.conflict');
  };
  if (!accept)
    return command(ctx, (tx) => {
      consume();
      ctx.feed.append(tx, [{ topic: 'skills', entityId: id, op: 'upsert' }]);
      return view(ctx, read(ctx, id));
    });
  const row = editable(read(ctx, id));
  const { content, files } = unpack(ctx, row.name, await verify(ctx, e));
  const stage = await stageFiles(ctx, files);
  try {
    await verify(ctx, e);
    return command(ctx, (tx) => {
      const current = editable(read(ctx, id));
      if (e.version !== current.version || current.agentId !== row.agentId)
        throw new KodaError('db.conflict');
      consume();
      const saved = append(
        ctx,
        tx,
        current,
        {
          ...content,
          files: stage.files,
          author: 'external',
          trusted: false,
          tainted: true,
          note: null,
          runId: null,
        },
        'local-desktop',
      );
      return view(ctx, saved);
    });
  } finally {
    stage.release();
  }
}
