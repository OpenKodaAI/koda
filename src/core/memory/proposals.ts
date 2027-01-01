import * as z from 'zod';
import { MemoryIdSchema } from '@koda/contracts/entities/memory';
import type { ReasonCode } from '@koda/contracts/entities/guardrails';
import type { WriteTx } from '../db';
import type { MemoryDeps } from './ports';
import { lookup, validate, type Row } from './rows';
import { settle } from './mutations';
import { KodaError } from '../kernel';
import { Recorded, WriteCall } from './run';
import { charge, runFacts, type Call, type Facts } from './run';
import { counts, erase, updated } from './mutations';
import { digest } from './inference';

const Subject = z.strictObject({
  action: z.enum(['save', 'pin', 'delete']),
  id: MemoryIdSchema,
  stamp: z.string().length(64),
  pin: z.boolean(),
  recorded: Recorded.optional(),
  askReasons: WriteCall.shape.askReasons,
});
type Subject = z.output<typeof Subject>;
type Action = Subject['action'];
function stamp(r: Row) {
  return digest([
    r.seq,
    r.kind,
    r.title,
    r.content,
    r.pinned,
    r.tainted,
    r.source,
    r.status === 'pending' ? 0 : r.updated_at,
    r.scope,
    r.agent_id ?? '',
  ]);
}
function proposalReasons(run: Facts, call: Call, r: Row, action: Action, pin: boolean) {
  const reasons: ReasonCode[] = [];
  if (pin) reasons.push('pin_request');
  if (run.tainted || run.exposed) reasons.push('tainted_persistent');
  if (run.external || !r.agent_id || (action === 'delete' && (r.source !== 'agent' || r.pinned)))
    reasons.push('protected_record');
  const askReasons = call.askReasons;
  const all = [...new Set([...reasons, ...(askReasons ?? [])])].slice(0, 16);
  if (!all.length) all.push('protected_record');
  return all;
}

export function propose(
  d: MemoryDeps,
  tx: WriteTx,
  run: Facts,
  call: Call,
  r: Row,
  action: Action,
  pin = false,
  replacesApprovalId?: string,
) {
  const askReasons = call.askReasons;
  const rows = [{ labelKey: 'approval.memory.title', value: r.title }];
  for (let start = 0; start < r.content.length; start += 2000)
    rows.push({ labelKey: 'approval.memory.content', value: r.content.slice(start, start + 2000) });
  if (pin) rows.push({ labelKey: 'approval.memory.pin', value: 'true' });
  const recorded = call.recorded
    ? {
        ...call.recorded,
        sources: call.recorded.sources
          .filter((source) => !d.redactor.containsSecret(source))
          .slice(0, 16),
      }
    : undefined;
  if (recorded)
    for (const source of recorded.sources) {
      rows.push({ labelKey: 'approval.memory.source', value: source });
    }
  const remove = action === 'delete';
  const { approvalId } = d.approvals.raise(
    {
      kind: remove ? 'memory.delete' : 'memory.write',
      runId: run.runId,
      messageId: call.messageId,
      stepId: null,
      details: { external: run.external, global: false, rows },
      alwaysOffered: false,
      options: ['allow-once', 'deny'],
      reasonCodes: proposalReasons(run, call, r, action, pin),
      subjectRef: JSON.stringify({ action, id: r.id, stamp: stamp(r), pin, recorded, askReasons }),
      toolName: remove ? 'forget_memory' : 'remember',
      classes: [remove ? 'delete' : 'write'],
    },
    tx,
  );
  if (action === 'save')
    tx.conn.prepare('UPDATE memories SET approval_id=? WHERE id=?').run(approvalId, r.id);
  if (!remove)
    d.appendBlock(tx, {
      messageId: call.messageId,
      memoryId: r.id,
      status: 'pending',
      approvalId,
      ...(replacesApprovalId ? { replacesApprovalId } : {}),
      text: r.title,
    });
  return approvalId;
}
interface Approval {
  state: string;
  kind: string;
  answer: string | null;
  run_id: string;
  agent_id: string;
  subject_ref: string | null;
  message_id: string;
}
function subjectOf(a: Approval) {
  try {
    return Subject.parse(JSON.parse(a.subject_ref ?? ''));
  } catch {
    return;
  }
}
function decision(d: MemoryDeps, tx: WriteTx, id: string) {
  const a = tx.conn
    .prepare(
      `SELECT state,kind,answer,run_id,agent_id,subject_ref,message_id FROM approvals
 WHERE id=? AND kind IN ('memory.write','memory.delete')`,
    )
    .get(id) as Approval | undefined;
  if (!a || a.state === 'pending') return;
  const subject = subjectOf(a);
  if (!subject || (subject.action === 'delete') !== (a.kind === 'memory.delete')) return;
  const key = 'memory.decision.' + id;
  if (d.meta.get(key) !== undefined) return;
  d.meta.set(tx, key, true);
  const row = lookup(tx.conn, subject.id);
  if (row && !boundTo(row, a, subject, id)) return;
  return { a, subject, row };
}

function boundTo(row: Row, a: Approval, subject: Subject, id: string) {
  if (row.agent_id && row.agent_id !== a.agent_id) return false;
  // A replacement owns the card once the saving proposal has a new approval id.
  if (subject.action !== 'save') return true;
  return row.status === 'pending' && row.approval_id === id && row.run_id === a.run_id;
}

function mayApply(d: MemoryDeps, tx: WriteTx, a: Approval, subject: Subject) {
  if (a.state !== 'answered' || a.answer !== 'allow-once') return false;
  const facts = runFacts(d, a.run_id, subject.recorded);
  if (facts.agentId !== a.agent_id || !facts.owner.memory_enabled) return false;
  charge(d, tx, facts, true);
  return true;
}

function saveOrPin(d: MemoryDeps, tx: WriteTx, row: Row, subject: Subject, allowed: boolean) {
  if (allowed) validate(d, row, !row.agent_id);
  const warning =
    allowed && subject.pin && counts(tx.conn, row.agent_id).pinned >= 20
      ? ('memory.pin_limit' as const)
      : undefined;
  if (subject.action === 'save') settle(d, tx, row, allowed, subject.pin && !warning, 'system');
  else if (allowed && !warning) {
    tx.conn
      .prepare('UPDATE memories SET pinned=1,updated_at=? WHERE id=?')
      .run(d.clock.now(), row.id);
    updated(d, tx, row, 'system', false);
  }
  return warning;
}

export function resolveApproval(d: MemoryDeps, tx: WriteTx, id: string) {
  const result = decision(d, tx, id);
  if (!result) return;
  const { a, subject, row } = result;
  const card = { messageId: a.message_id, memoryId: subject.id, approvalId: id };
  function reject() {
    if (a.kind === 'memory.write') d.appendBlock(tx, { ...card, status: 'rejected' });
  }
  if (!row) return reject();
  const fresh = subject.stamp === stamp(row);
  if (subject.action !== 'save' && (row.status !== 'active' || !fresh)) return reject();
  const allowed = fresh && mayApply(d, tx, a, subject);
  if (subject.action === 'delete') {
    if (allowed) erase(d, tx, [row], 'system', 'agent');
    return;
  }
  const warning = saveOrPin(d, tx, row, subject, allowed);
  if (!allowed) return reject();
  d.appendBlock(tx, {
    ...card,
    text: row.title,
    status: 'saved',
    ...(warning ? { warning } : {}),
  });
  return warning;
}

// A card only authorizes its displayed text. Replace it atomically with an owner edit.
export function refreshProposal(d: MemoryDeps, tx: WriteTx, row: Row, id: string) {
  const prior = tx.conn
    .prepare(
      "SELECT subject_ref FROM approvals WHERE id=? AND kind='memory.write' AND state='pending'",
    )
    .get(id) as Approval | undefined;
  const subject = prior && subjectOf(prior);
  if (
    !subject ||
    subject.action !== 'save' ||
    subject.id !== row.id ||
    !row.run_id ||
    !row.message_id
  )
    throw new KodaError('memory.invalid');
  const run = runFacts(d, row.run_id, subject.recorded);
  propose(
    d,
    tx,
    run,
    {
      runId: row.run_id,
      messageId: row.message_id,
      callId: id,
      recorded: subject.recorded,
      ...(subject.askReasons ? { askReasons: subject.askReasons } : {}),
    },
    row,
    'save',
    subject.pin,
    id,
  );
  if (!d.approvals.supersedeProposal(tx, id)) throw new KodaError('memory.invalid');
}
