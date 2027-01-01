import * as z from 'zod';
import {
  SkillDetailSchema,
  SkillIdSchema,
  SkillFormSchema,
  SkillPlacementSchema,
  type SkillPlacement,
} from '@koda/contracts/entities/skills';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent, type WriteTx } from '../db';
import { KodaError } from '../kernel';
import { fileSchema, validatePaths } from './files';
import { extraSchema } from './format';
import type { SkillsDeps } from './ports';

export const DAY = 86_400_000;
const flag = z.union([z.literal(0), z.literal(1)]).transform((n) => n === 1);
const history = SkillDetailSchema.shape.versions.element;
const body = SkillFormSchema.pick({
  name: true,
  title: true,
  description: true,
  instructions: true,
  tools: true,
})
  .strip()
  .extend({
    files: z.array(fileSchema).max(50),
    extra: extraSchema,
    author: history.shape.author,
    note: history.shape.note,
    tainted: z.boolean(),
    runId: idSchema('run').nullable(),
  });
export const snapshot = body.extend({ trusted: z.boolean() });
export type Draft = z.infer<typeof snapshot>;
export const recordSchema = body.extend({
  id: SkillIdSchema,
  trusted: flag,
  source: SkillDetailSchema.shape.source,
  scope: z.enum(['agent', 'global', 'built-in']),
  agentId: idSchema('agt').nullable(),
  version: z.int().positive(),
  currentVersion: z.int().positive(),
  updatedAt: z.int(),
  state: z.enum(['pending', 'active', 'deleted']),
  deletedAt: z.int().nullable(),
  tainted: flag,
});
export type Row = z.infer<typeof recordSchema>;
export interface Context extends SkillsDeps {
  changed(id: string): void;
}
const SELECT = `select s.id,s.name,s.agent_id agentId,s.scope,s.source,s.state,s.current_version currentVersion,
  s.updated_at updatedAt,s.deleted_at deletedAt,s.scripts_trusted trusted,v.version,v.title,v.description,
  v.instructions,v.tools,v.files,v.frontmatter_extra extra,v.author,v.run_id runId,v.tainted,v.note
  from skills s join skill_versions v on v.skill_id=s.id`;
function parse(ctx: Context, raw: unknown) {
  try {
    const row = raw as { tools: string; files: string; extra: string };
    const result = recordSchema.parse({
      ...row,
      tools: JSON.parse(row.tools),
      files: JSON.parse(row.files),
      extra: JSON.parse(row.extra),
    });
    if ((result.scope === 'agent') !== (result.agentId !== null))
      throw new KodaError('skill.invalid');
    validatePaths(ctx.archives.validateArchiveEntries, result.files);
    return result;
  } catch {
    throw new KodaError('skill.invalid');
  }
}
export function read(ctx: Context, id: string, version?: number, anyState = false): Row {
  const row = ctx.db.conn
    .prepare(
      SELECT +
        ` where s.id=? and v.version=coalesce(?,s.current_version)
   and (?=1 or s.state='active')`,
    )
    .get(id, version ?? null, Number(anyState));
  if (!row) throw new KodaError('skill.not_found');
  return parse(ctx, row);
}

export function reviewable(ctx: Context, id: string, principal: Principal, version?: number) {
  const row = read(ctx, id, version, principal === 'local-desktop');
  if (row.state === 'deleted') throw new KodaError('skill.not_found');
  return row;
}

export function active(ctx: Context) {
  return ctx.db.conn
    .prepare(
      SELECT + " where s.state='active' and v.version=s.current_version order by s.name,s.id",
    )
    .all()
    .map((row) => parse(ctx, row));
}

export function requireAgent(ctx: Context, id: string) {
  if (!ctx.db.conn.prepare("select 1 from agents where id=? and state<>'deleting'").get(id))
    throw new KodaError('agent.not_found');
}
export function placement(row: {
  scope: string;
  agentId?: string | null | undefined;
}): SkillPlacement {
  if (row.scope === 'agent' && row.agentId)
    return SkillPlacementSchema.parse({ scope: row.scope, agentId: row.agentId });
  if (row.scope !== 'agent' && !row.agentId) return { scope: 'global' };
  throw new KodaError('skill.invalid');
}
export function editable(row: Row) {
  if (row.scope === 'built-in') throw new KodaError('skill.built_in_read_only');
  return row;
}
export function taken(ctx: Context, name: string, target: SkillPlacement, except?: string) {
  return !!ctx.db.conn
    .prepare(
      `select 1 from skills where name=? and state<>'deleted' and id<>?
  and (?='global' or scope<>'agent' or agent_id=?) limit 1`,
    )
    .get(name, except ?? '', target.scope, target.scope === 'agent' ? target.agentId : null);
}
export function checkName(ctx: Context, name: string, target: SkillPlacement, except?: string) {
  const id = target.scope === 'agent' ? target.agentId : null;
  if (id) requireAgent(ctx, id);
  if (taken(ctx, name, target, except)) throw new KodaError('skill.name_taken');
  const count = ctx.db.conn
    .prepare(
      `select count(*) from skills
  where state<>'deleted' and scope=? and agent_id is ? and id<>?`,
    )
    .pluck()
    .get(target.scope, id, except ?? '') as number;
  if (count >= (id ? 100 : 500)) throw new KodaError('skill.limit_reached');
}

export function notify(
  ctx: Context,
  tx: WriteTx,
  id: string,
  agentId?: string | null,
  deleted = false,
) {
  ctx.feed.append(tx, [
    { topic: 'skills', entityId: id, op: deleted ? 'delete' : 'upsert' },
    ...(agentId ? [{ topic: 'agents' as const, entityId: agentId, op: 'upsert' as const }] : []),
  ]);
  tx.afterCommit(() => ctx.changed(id));
}

type LibraryEvent =
  'skill.moved' | 'skill.deleted' | 'skill.restored' | 'skill.scripts_trusted' | 'skill.imported';
export function event(
  ctx: Context,
  tx: WriteTx,
  principal: Principal,
  kind: LibraryEvent,
  row: Row,
) {
  publishEvent(ctx, tx, kind, principal, {
    skillId: row.id,
    ...(row.agentId ? { agentId: row.agentId } : {}),
  });
  notify(ctx, tx, row.id, row.agentId, kind === 'skill.deleted');
}

export function command<T>(ctx: Context, fn: (tx: WriteTx) => T) {
  return ctx.db.write((tx) => {
    const value = fn(tx);
    return { value, changeSeq: ctx.feed.head() };
  });
}
