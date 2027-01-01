import * as z from 'zod';
import type { Approval } from '@koda/contracts/entities/approval';
import type { Principal } from '@koda/contracts/principal';
import { MessageParamsSchema } from '@koda/contracts/schemas/error';
import {
  createNeedsYou,
  type ApprovalSnapshot,
  type DeferredLookup,
  type InboxService,
  type InboxSources,
  type NeedsYouService,
  type RunSnapshot,
} from '../../inbox';
import { createEventCursors, type Db } from '../../db';
import { workFactsOf } from './m7-inbox-facts';
import { mentionFacts } from './m11-mentions';
import { startSubject } from './m9-session-runs';
import type { Kernel } from './types';

/**
 * Package A wave 2 (L25 §5.13, R106): the inbox producers and the needs-you projection over the
 * run and approval stores. The consumers see them only as `InboxSources`; the SQL below is the one
 * place that reads `runs`, `approvals` and `tool_calls` for them.
 */

/** What other modules offer the producers. */
export type InboxPorts = Pick<
  InboxSources,
  'heldPushes' | 'deferredWrites' | 'hadStopped' | 'viewing' | 'forgeLogin'
>;

interface RunRow {
  id: string;
  agent_id: string;
  conversation_id: string;
  status: string;
  resume_to: string | null;
  hold_reason: string | null;
  hold_until: number | null;
  parent_run_id: string | null;
  input_message_id: string | null;
  task_id: string | null;
  automation_run_id: string | null;
  updated_at: number;
  unknown_step: number;
  takeover: string | null;
  error_code: string | null;
  error_params: string | null;
}

interface ApprovalRow {
  id: string;
  kind: string;
  state: ApprovalSnapshot['state'];
  run_id: string | null;
  agent_id: string | null;
  conversation_id: string | null;
  message_id: string | null;
  tool_name: string | null;
  target: string | null;
  blocking: number;
  subject_ref: string | null;
  requested_at: number;
  expires_at: number | null;
}

const RUN_SELECT = `select id, agent_id, conversation_id, status, resume_to, hold_reason, hold_until,
  parent_run_id, input_message_id, task_id, automation_run_id, updated_at, error_code, error_params,
  exists (select 1 from tool_calls t where t.run_id = runs.id and t.status = 'unknown') as unknown_step,
  (select s.takeover from computer_sessions s where s.run_id = runs.id and s.state = 'taken_over'
    limit 1) as takeover
  from runs`;

const APPROVAL_SELECT = `select a.id, a.kind, a.state, a.run_id, a.agent_id,
  coalesce(a.conversation_id, r.conversation_id) as conversation_id, a.message_id, a.tool_name,
  a.target, a.blocking, a.subject_ref, a.requested_at, a.expires_at
  from approvals a left join runs r on r.id = a.run_id`;

/** The texts of the kinds of a take-over (L23 §5.8). No other key gets into a title. */
const Takeover = z.object({
  reasonKey: z.string().regex(/^computer\.takeover\.[a-z_]{1,40}$/),
  expiresAt: z.iso.datetime(),
});

function takeoverOf(stored: string): RunSnapshot['takeover'] {
  const { data } = Takeover.safeParse(JSON.parse(stored));
  return data && { reasonKey: data.reasonKey, expiresAt: Date.parse(data.expiresAt) };
}

function errorOf({ error_code, error_params }: RunRow): RunSnapshot['error'] {
  if (error_code === null) return;
  const params =
    error_params === null ? undefined : MessageParamsSchema.parse(JSON.parse(error_params));
  return { code: error_code, ...(params ? { params } : {}) };
}

function runOf(row: RunRow): RunSnapshot {
  return {
    id: row.id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    status: row.status,
    resumeTo: row.resume_to,
    holdReason: row.hold_reason,
    holdUntil: row.hold_until,
    parentRunId: row.parent_run_id,
    inputMessageId: row.input_message_id,
    taskId: row.task_id,
    automationRunId: row.automation_run_id,
    changedAt: row.updated_at,
    hasUnknownStep: row.unknown_step === 1,
    error: row.status === 'failed' ? errorOf(row) : undefined,
    takeover: row.takeover === null ? undefined : takeoverOf(row.takeover),
  };
}

const TEAM_ABOUT = {
  agent_create: 'agents',
  channel_create: 'channel',
  channel_invite: 'invite',
} as const;

/** The name of these tools says nothing to a person: the site does, or what it is about. */
function aboutOf(row: ApprovalRow): Pick<ApprovalSnapshot, 'about' | 'title'> {
  if (row.tool_name === 'browser_fill_secret' && row.target)
    return { about: 'fill', title: row.target };
  const starts = row.tool_name === 'computer' && row.subject_ref?.startsWith(startSubject(''));
  const about = starts ? 'screen' : TEAM_ABOUT[row.tool_name as keyof typeof TEAM_ABOUT];
  return { ...(about ? { about } : {}), title: row.tool_name ?? row.target ?? '' };
}

function approvalOf(row: ApprovalRow): ApprovalSnapshot {
  return {
    id: row.id,
    kind: row.kind,
    state: row.state,
    runId: row.run_id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    ...aboutOf(row),
    blocking: row.blocking === 1,
    requestedAt: row.requested_at,
    expiresAt: row.expires_at,
  };
}

export function inboxSourcesOf(db: Db, more: InboxPorts = {}): InboxSources {
  const run = db.conn.prepare(`${RUN_SELECT} where id = ?`);
  const approval = db.conn.prepare(`${APPROVAL_SELECT} where a.id = ?`);
  const blocking = db.conn.prepare(
    `${APPROVAL_SELECT} where a.run_id = ? and a.blocking = 1 and a.state = 'pending'
     order by a.requested_at, a.id`,
  );
  const standalone = db.conn.prepare(
    `${APPROVAL_SELECT} where a.state = 'pending' and (a.blocking = 0 or a.run_id is null)
     order by a.requested_at, a.id`,
  );
  const candidates = db.conn.prepare(
    `${RUN_SELECT} where status in ('waiting_approval', 'waiting_input', 'held', 'interrupted')
       or (status = 'paused' and resume_to = 'waiting_approval')
       or (status not in ('completed', 'failed', 'cancelled')
         and exists (select 1 from tool_calls t where t.run_id = runs.id and t.status = 'unknown'))`,
  );
  const takeovers = db.conn
    .prepare<[string], string | null>(
      `select (select e.type from session_events e
          where e.session_id = s.session_id and e.run_id = s.run_id
            and e.type in ('computer.takeover_requested', 'computer.takeover_ended')
            and e.payload ->> 'computerSessionId' = s.id order by e.seq desc limit 1)
        from computer_sessions s where s.run_id = ? and s.end_reason = 'timeout'
        order by s.ended_at desc limit 1`,
    )
    .pluck();
  const agent = db.conn.prepare('select name from agents where id = ?').pluck();
  return {
    run: (id) => {
      const row = run.get(id) as RunRow | undefined;
      return row ? runOf(row) : undefined;
    },
    takeoverExpired: (runId) => takeovers.get(runId) === 'computer.takeover_requested',
    approval: (id) => {
      const row = approval.get(id) as ApprovalRow | undefined;
      return row ? approvalOf(row) : undefined;
    },
    pendingBlocking: (runId) => (blocking.all(runId) as ApprovalRow[]).map(approvalOf),
    pendingStandalone: () => (standalone.all() as ApprovalRow[]).map(approvalOf),
    candidateRuns: () => (candidates.all() as RunRow[]).map(runOf),
    agentName: (id) => agent.get(id) as string | undefined,
    mentions: mentionFacts(db),
    ...workFactsOf(db),
    ...more,
  };
}

/** Builds the consumers over the kernel's database and starts them (safe mode too: the rows follow the stored events). */
export function buildNeedsYou(
  k: Kernel,
  deps: {
    inbox: InboxService;
    approvals: { accessRow(id: string): unknown; get(id: string, viewer?: Principal): Approval };
    scopesOf(principal: Principal): readonly string[];
  } & InboxPorts,
): NeedsYouService {
  const service = createNeedsYou({
    db: k.db,
    feed: k.feed,
    cursors: createEventCursors(k),
    clock: k.clock,
    inbox: deps.inbox,
    sources: inboxSourcesOf(k.db, {
      heldPushes: deps.heldPushes,
      deferredWrites: deps.deferredWrites,
      hadStopped: deps.hadStopped,
      viewing: deps.viewing,
      forgeLogin: deps.forgeLogin,
    }),
    bus: { emit: (name, payload) => k.domainBus.emit(name, payload) },
    warn: (message, fields) => k.logger.warn(message, fields),
    onFeedAppended: (handler) => k.bus.on('feed.appended', () => handler()),
  });
  const { approvals, deferredWrites } = deps;
  const mayApprove = (viewer: Principal) =>
    viewer === 'local-desktop' || deps.scopesOf(viewer).includes('approve');
  const deferred: DeferredLookup = (callId, viewer = 'local-desktop') => {
    const call = mayApprove(viewer) ? deferredWrites?.forCall(callId) : undefined;
    return call && { hostId: call.hostId as `hst_${string}`, callId };
  };
  deps.inbox.attachNeedsYou((id, viewer = 'local-desktop') => {
    if (!approvals.accessRow(id)) return undefined;
    const approval = approvals.get(id, viewer);
    // A device sees each question, and buttons only where its answer can count (L25 AC 25).
    const mayAnswer =
      viewer === 'local-desktop' ||
      (mayApprove(viewer) &&
        (approval.answerableBy === 'any' || approval.deviceChallenge !== undefined));
    return mayAnswer ? approval : { state: approval.state, options: [] };
  }, deferred);
  service.start();
  k.bus.on('core.stopping', () => service.stop());
  return service;
}
