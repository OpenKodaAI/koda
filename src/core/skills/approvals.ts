import * as z from 'zod';
import { SkillIdSchema } from '@koda/contracts/entities/skills';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { read, reviewable, snapshot, type Context, type Row, type Draft } from './records';
import { append, publish, purge, refs } from './versions';
import { type Request, askReasons } from './write-request';

const proposal = z.strictObject({
  askReasons,
  agentId: idSchema('agt'),
  runId: idSchema('run'),
  id: SkillIdSchema,
  global: z.boolean(),
  external: z.boolean(),
  tainted: z.boolean(),
  exposed: z.boolean(),
  sources: z.array(z.string()),
  version: z.int().positive(),
  draft: snapshot.nullable(),
});
type Proposal = z.infer<typeof proposal>;

export function reviewRow(
  ctx: Context,
  id: string,
  principal: Principal,
  version?: number,
  approvalId?: string,
): Row {
  if (!approvalId) return reviewable(ctx, id, principal, version);
  if (principal !== 'local-desktop' || version !== undefined)
    throw new KodaError('skill.not_found');
  const card = ctx.db.conn
    .prepare(
      `select payload,agent_id,run_id,requested_at from approvals
    where id=? and subject_ref=? and kind='skill.write' and state='pending'
    and payload is not null and (expires_at is null or expires_at>?)`,
    )
    .get(approvalId, id, ctx.clock.now()) as
    { payload: string; agent_id: string; run_id: string; requested_at: number } | undefined;
  if (!card) throw new KodaError('skill.not_found');
  const p = proposal.parse(JSON.parse(card.payload));
  if (p.id !== id || card.agent_id !== p.agentId || card.run_id !== p.runId)
    throw new KodaError('skill.not_found');
  const base = reviewable(ctx, id, principal);
  if (
    p.version !== base.version ||
    base.agentId !== (p.global ? null : p.agentId) ||
    base.state !== (p.draft ? 'active' : 'pending')
  )
    throw new KodaError('skill.not_found');
  return {
    ...base,
    ...p.draft,
    version: p.draft ? base.version + 1 : base.version,
    trusted: false,
    updatedAt: card.requested_at,
  };
}

function proposalReasons(p: Proposal) {
  const reasons = new Set<string>();
  if (p.tainted || p.external || p.exposed) reasons.add('tainted_persistent');
  if (p.global) reasons.add('protected_record');
  for (const reason of p.askReasons ?? []) reasons.add(reason);
  return [...reasons].slice(0, 16);
}

function flags(p: Proposal) {
  return [
    ...(p.global ? ['global'] : []),
    ...(p.external ? ['external'] : []),
    ...(p.tainted ? ['tainted'] : []),
    ...(p.exposed ? ['exposed'] : []),
    ...p.sources,
  ]
    .join(', ')
    .slice(0, 2000);
}
const pending = (id: string) => ({ kind: 'skill_file' as const, id: 'pending:' + id });

export function ask(
  ctx: Context,
  tx: WriteTx,
  r: Pick<
    Request,
    'agentId' | 'runId' | 'tainted' | 'external' | 'exposed' | 'sources' | 'op' | 'askReasons'
  >,
  row: Row,
  draft: Draft | null,
) {
  const { agentId, runId, tainted, external, exposed, sources } = r;
  const global = !row.agentId;
  const payload = proposal.parse({
    agentId,
    runId,
    id: row.id,
    askReasons: r.askReasons,
    global,
    tainted,
    external,
    exposed,
    sources,
    version: row.version,
    draft,
  });
  const { approvalId } = ctx.approvals.raise(
    {
      kind: 'skill.write',
      runId,
      stepId: null,
      toolName: r.op,
      subjectRef: row.id,
      options: ['allow-once', 'deny'],
      reasonCodes: proposalReasons(payload),
      details: {
        global,
        external,
        rows: [
          { labelKey: 'approval.skill.name', value: row.name },
          { labelKey: 'approval.skill.reason', value: flags(payload) },
        ],
      },
    },
    tx,
  );
  const saved = tx.conn
    .prepare(
      `update approvals set payload=? where id=? and state='pending'
    and kind='skill.write' and run_id=? and subject_ref=?`,
    )
    .run(JSON.stringify(payload), approvalId, runId, row.id);
  if (saved.changes !== 1) throw new KodaError('db.conflict');
  if (draft) refs(ctx, tx, 'addRef', draft.files, pending(approvalId));
}

function activate(ctx: Context, tx: WriteTx, p: Proposal, allowed: boolean) {
  if (!tx.conn.prepare("select 1 from skills where id=? and state='pending'").get(p.id)) return;
  if (!allowed) {
    purge(ctx, tx, p.id);
    return;
  }
  const row = read(ctx, p.id, undefined, true);
  if (p.version !== row.version || (p.global ? null : p.agentId) !== row.agentId)
    throw new KodaError('db.conflict');
  tx.conn
    .prepare("update skills set state='active',updated_at=? where id=?")
    .run(ctx.clock.now(), p.id);
  publish(ctx, tx, `agent:${p.agentId}`, read(ctx, p.id), true);
}

function apply(ctx: Context, tx: WriteTx, p: Proposal, draft: Draft) {
  const valid = tx.conn
    .prepare(
      `select 1 from skills where id=? and state='active' and scope<>'built-in'
 and current_version=? and agent_id is ?`,
    )
    .get(p.id, p.version, p.global ? null : p.agentId);
  if (!valid) return;
  // Trust is deliberately derived again. A pending draft is never authority to trust files.
  append(
    ctx,
    tx,
    read(ctx, p.id),
    { ...draft, trusted: false, author: 'agent', runId: p.runId },
    `agent:${p.agentId}`,
  );
}

/** The approval owner calls this inside the transaction that closes the card. */
export function resolve(ctx: Context, tx: WriteTx, id: string) {
  const row = tx.conn
    .prepare(
      `select state,answer,payload,run_id,agent_id,subject_ref from approvals
   where id=? and kind='skill.write' and state<>'pending' and payload is not null`,
    )
    .get(id) as
    | {
        state: string;
        answer: string | null;
        payload: string;
        run_id: string;
        agent_id: string;
        subject_ref: string;
      }
    | undefined;
  if (!row) return;
  const p = proposal.parse(JSON.parse(row.payload));
  if (p.id !== row.subject_ref || p.agentId !== row.agent_id || p.runId !== row.run_id)
    throw new KodaError('db.conflict');
  const allowed = row.state === 'answered' && row.answer === 'allow-once';
  if (p.draft) {
    if (allowed) apply(ctx, tx, p, p.draft);
    refs(ctx, tx, 'removeRef', p.draft.files, pending(id));
  } else activate(ctx, tx, p, allowed);
  tx.conn.prepare('update approvals set payload=null where id=?').run(id);
}

/** Invalidate the old card before publishing edited bytes. Its stale answer must be inert. */
export function replacePending(ctx: Context, tx: WriteTx, id: string, next?: Row) {
  const old = tx.conn
    .prepare(
      `select id,payload from approvals where kind='skill.write' and state='pending'
 and subject_ref=? and payload is not null`,
    )
    .get(id) as { id: string; payload: string } | undefined;
  if (!old) throw new KodaError('db.conflict');
  const p = proposal.parse(JSON.parse(old.payload));
  if (p.draft !== null || p.id !== id) throw new KodaError('db.conflict');
  tx.conn.prepare('update approvals set payload=null where id=?').run(old.id);
  if (!ctx.approvals.supersedeProposal(tx, old.id)) throw new KodaError('db.conflict');
  if (next) ask(ctx, tx, { ...p, op: 'create_skill' }, next, null);
}
