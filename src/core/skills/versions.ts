import { idSchema } from '@koda/contracts/schemas/ids';
import type { SkillPlacement } from '@koda/contracts/entities/skills';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent, type WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { BlobOwner } from '../storage';
import { fileSchema, validatePaths, type StoredFile } from './files';
import { reviseDisabledAgents } from './enabled';
import {
  checkName,
  editable,
  notify,
  placement,
  read,
  snapshot,
  type Context,
  type Draft,
  type Row,
} from './records';

export function refs(
  ctx: Context,
  tx: WriteTx,
  op: 'addRef' | 'removeRef',
  files: readonly StoredFile[],
  owner: BlobOwner,
) {
  for (const file of files) {
    if (op === 'addRef') {
      const info = ctx.blobs.info(file.blobId);
      if (info?.status !== 'ok' || info.sizeBytes !== file.sizeBytes)
        throw new KodaError('skill.file_not_found');
    }
    ctx.blobs[op](tx, file.blobId, { kind: owner.kind, id: owner.id + ':' + file.path });
  }
}

function discardVersions(ctx: Context, tx: WriteTx, id: string, all = false) {
  const old = tx.conn
    .prepare(
      `select version,files from skill_versions where skill_id=?
    and (?=1 or (version<>1 and version not in
      (select version from skill_versions where skill_id=? and version<>1 order by version desc limit 99)))`,
    )
    .all(id, Number(all), id) as { version: number; files: string }[];
  for (const { version, files } of old) {
    refs(ctx, tx, 'removeRef', fileSchema.array().parse(JSON.parse(files)), {
      kind: 'skill_file',
      id: id + ':' + version,
    });
    tx.conn.prepare('delete from skill_versions where skill_id=? and version=?').run(id, version);
  }
}
export function purge(ctx: Context, tx: WriteTx, id: string) {
  discardVersions(ctx, tx, id, true);
  tx.conn.prepare('delete from skills where id=?').run(id);
  notify(ctx, tx, id, null, true);
}

function insert(ctx: Context, tx: WriteTx, id: string, version: number, input: Draft) {
  const parsed = snapshot.safeParse(input);
  if (!parsed.success) throw new KodaError('skill.invalid');
  const { title, description, instructions, tools, files, extra, author, tainted, note, runId } =
    parsed.data;
  if (!title.trim() || description.trim().length < 12) throw new KodaError('skill.invalid');
  validatePaths(ctx.archives.validateArchiveEntries, files);
  tx.conn
    .prepare(
      `insert into skill_versions(skill_id,version,title,description,instructions,tools,files,
  frontmatter_extra,author,run_id,tainted,note,created_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      version,
      title,
      description,
      instructions,
      JSON.stringify(tools),
      JSON.stringify(files),
      JSON.stringify(extra),
      author,
      runId,
      Number(tainted),
      note,
      ctx.clock.now(),
    );
  refs(ctx, tx, 'addRef', files, { kind: 'skill_file', id: id + ':' + version });
  if (version > 100) discardVersions(ctx, tx, id);
}
export function publish(
  ctx: Context,
  tx: WriteTx,
  principal: Principal,
  row: Row,
  created: boolean,
) {
  const author = principal.startsWith('agent:')
    ? 'agent'
    : row.author === 'agent'
      ? 'user'
      : row.author;
  const agentId = principal.startsWith('agent:')
    ? idSchema('agt').parse(principal.slice('agent:'.length))
    : row.agentId;
  publishEvent(
    ctx,
    tx,
    created ? 'skill.created' : 'skill.revised',
    principal,
    {
      skillId: row.id,
      version: row.version,
      author,
      ...(agentId ? { agentId } : {}),
    },
    { entityKind: 'skill', entityId: row.id },
  );
  notify(ctx, tx, row.id, row.agentId);
}

export interface NewSkill {
  source: Row['source'];
  target: SkillPlacement;
  principal: Principal;
  origin?: Record<string, string>;
  pending?: boolean;
  id?: string;
}
export function create(ctx: Context, tx: WriteTx, draft: Draft, options: NewSkill) {
  const { source, target, principal, origin, pending } = options;
  const id = options.id ?? ctx.ids.next('skl');
  checkName(ctx, draft.name, target);
  const scope = source === 'built-in' ? 'built-in' : target.scope;
  const now = ctx.clock.now();
  tx.conn
    .prepare(
      `insert into skills(id,name,scope,source,agent_id,scripts_trusted,state,origin,
   created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      draft.name,
      scope,
      source,
      target.scope === 'agent' ? target.agentId : null,
      Number(draft.trusted),
      pending ? 'pending' : 'active',
      origin ? JSON.stringify(origin) : null,
      now,
      now,
    );
  insert(ctx, tx, id, 1, draft);
  const row = read(ctx, id, undefined, true);
  if (!pending) publish(ctx, tx, principal, row, true);
  return row;
}

export function append(ctx: Context, tx: WriteTx, row: Row, draft: Draft, principal: Principal) {
  if (principal !== 'system' || draft.author !== 'built-in') editable(row);
  const { id, currentVersion } = row;
  checkName(ctx, draft.name, placement(row), id);
  const version = currentVersion + 1;
  const update = tx.conn
    .prepare(
      `update skills set current_version=?,name=?,scripts_trusted=?,updated_at=?
   where id=? and current_version=? and state<>'deleted'`,
    )
    .run(version, draft.name, Number(draft.trusted), ctx.clock.now(), id, currentVersion);
  if (!update.changes) throw new KodaError('db.conflict');
  if (row.name !== draft.name) reviseDisabledAgents(ctx, tx, id);
  insert(ctx, tx, id, version, draft);
  const next = read(ctx, id, undefined, true);
  if (next.state === 'active') publish(ctx, tx, principal, next, false);
  return next;
}
