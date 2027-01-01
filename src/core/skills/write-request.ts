import * as z from 'zod';
import { ReasonCodeSchema } from '@koda/contracts/entities/guardrails';
import { SkillFormSchema } from '@koda/contracts/entities/skills';
import { PermissionModeSchema } from '@koda/contracts/entities/common';
import { idSchema } from '@koda/contracts/schemas/ids';
import { KodaError } from '../kernel';
import type { SkillWrite } from './ports';
import type { Context } from './records';
import { validatePaths } from './files';
import { MAX_SOURCE } from './format';

const inline = z.strictObject({
  path: z.string().min(1).max(512),
  text: z
    .string()
    .max(MAX_SOURCE)
    .refine((text) => !text.includes('\0') && Buffer.byteLength(text) <= MAX_SOURCE),
});
const fields = SkillFormSchema.shape;
const base = {
  name: fields.name,
  title: fields.title,
  description: fields.description,
  instructions: fields.instructions,
  tools: fields.tools.optional(),
  files: z.array(inline).max(20).optional(),
};
const create = z.strictObject({ ...base, scope: fields.scope.optional() });
const revise = z
  .strictObject(base)
  .partial()
  .extend({
    name: fields.name,
    note: z.string().trim().min(1).max(1024),
  });
export const skillInputs = { create_skill: create, revise_skill: revise };
export const askReasons = z.array(ReasonCodeSchema).min(1).max(16).optional();
const facts = {
  askReasons,
  agentId: idSchema('agt'),
  rootRunId: idSchema('run'),
  runId: idSchema('run'),
  callId: z.string().min(1).max(512),
  tainted: z.boolean(),
  external: z.boolean(),
  exposed: z.boolean(),
  sources: z.array(z.string().min(1).max(512)).max(100),
  mode: PermissionModeSchema,
  depth: z.int().nonnegative(),
};
const schema = z.discriminatedUnion('op', [
  z.strictObject({ ...facts, op: z.literal('create_skill'), input: create }),
  z.strictObject({ ...facts, op: z.literal('revise_skill'), input: revise }),
]);
export type Request = z.infer<typeof schema>;

export function parseRequest(ctx: Context, write: SkillWrite): Request {
  const parsed = schema.safeParse(write);
  if (!parsed.success) throw new KodaError('skill.invalid');
  const request = parsed.data;
  const text = JSON.stringify(request);
  if (ctx.redact(text) !== text) throw new KodaError('skill.invalid');
  validatePaths(
    ctx.archives.validateArchiveEntries,
    (request.input.files ?? []).map((f) => ({
      path: f.path,
      sizeBytes: Buffer.byteLength(f.text),
    })),
  );
  return request;
}

/** The host records its original provenance, the desktop can only strengthen that gate. */
export function requireRun(ctx: Context, request: Request) {
  const row = ctx.db.conn
    .prepare(
      `select r.instruction_source source,t.state taint
  from runs r left join session_taint t on t.session_id=r.session_id
  where r.id=? and r.root_run_id=? and r.agent_id=?`,
    )
    .get(request.runId, request.rootRunId, request.agentId) as
    { source: string; taint: string | null } | undefined;
  if (!row) throw new KodaError('guardrail.denied');
  request.external ||= row.source === 'external';
  request.exposed ||= row.taint === 'exposed';
  request.tainted ||= row.taint === 'tainted';
}

export function needsApproval(request: Request, global: boolean) {
  return !!request.askReasons || global || request.tainted || request.exposed || request.external;
}
