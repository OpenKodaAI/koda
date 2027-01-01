import * as z from 'zod';
import { idSchema } from './schemas/id-schema';
import { ErrorCodeSchema } from './schemas/error';
import { IntegrityAction, M3_GUARDRAIL_EVENTS } from './events-m3-guardrails';

/**
 * Domain events of the M3 producers (L18 §2.6 rows of L03, L06, L07, L08, L09 and L25), spread
 * into `EVENT_CATALOGUE` by `events.ts`. Where L18 points to the owner's §3.4 without a payload
 * shape (rules, kill switch, limits, egress, shell jobs, tool definitions, `context.near_limit`,
 * `guardrail.denied`), the coordinator fixed an ids-and-enums payload here (RECONCILIATION R114).
 *
 * The retired names of L18 §2.6 are not catalogued: `approval.answered` (→ `approval.resolved`),
 * `run.ended`/`run.stopped` (→ `run.completed`/`failed`/`cancelled`), `session.started` (→
 * `runtime.process_started`, M6) and `tool.completed` (→ the session event `tool.finished`).
 */

const Count = z.number().int().min(0);
const ConversationId = idSchema('cnv');
const RunId = idSchema('run');
const SessionId = idSchema('ses');
const MessageId = idSchema('msg');
const ToolName = z.string().min(1).max(128);
const Table = z.string().min(1).max(64);
const RowRef = z.string().min(1).max(256);

/** L18 §2.6 note ¹: the payload every `run.*` event carries. */
const RunPayload = z.strictObject({
  runId: RunId,
  sessionId: SessionId,
  trigger: z.enum([
    'user',
    'retry',
    'task',
    'automation',
    'routine',
    'channel',
    'delegate',
    'recovery',
  ]),
  parentRunId: RunId.optional(),
  rootRunId: RunId.optional(),
  /** `run.held`: the hold reason of L06 §4.2. */
  reason: z.string().min(1).max(32).optional(),
  /** `run.waiting` / `run.resumed`. */
  wait: z.enum(['approval', 'input']).optional(),
  waitSeq: Count.optional(),
  /** `run.interrupted`. */
  autoResume: z.boolean().optional(),
  /** `run.failed`. */
  error: ErrorCodeSchema.optional(),
});

const run = (name: string) => ({
  producer: `L06 §3.4 (${name})`,
  stored: true,
  audit: false,
  payload: RunPayload,
});

export const M3_EVENT_CATALOGUE = {
  // L03 §3.2 (row MAC, anchor)
  'row_mac.invalid': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({
      table: Table,
      id: RowRef,
      /**
       * `inserted` (a row with no recorded version), `deleted` (a recorded key with no row) and
       * `replayed` (a row at a lower or unknown version) name the L03 §5.14 cases (M3 integration,
       * R119); the other causes are the row's MAC or the state holder's.
       */
      cause: z.enum([
        'mac_mismatch',
        'missing_row',
        'version_rollback',
        'unsigned',
        'anchor',
        'inserted',
        'deleted',
        'replayed',
      ]),
      action: IntegrityAction,
      /** Redacted summary of the values found (L03 §5.14); never a secret. */
      found: z.record(z.string().max(64), z.union([z.string().max(256), z.number(), z.boolean()])),
    }),
  },
  'guardrails.anchor_unconfirmed': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({
      rows: z.array(z.strictObject({ table: Table, id: RowRef })).max(500),
    }),
  },

  // L06 §3.4
  'run.queued': run('queued'),
  'run.started': run('started'),
  'run.held': run('held'),
  'run.waiting': run('waiting'),
  'run.resumed': run('resumed'),
  'run.paused': run('paused'),
  'run.completed': run('completed'),
  'run.failed': run('failed'),
  'run.cancelled': run('cancelled'),
  'run.interrupted': run('interrupted'),
  'message.deleted': {
    producer: 'L06 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({ messageId: MessageId, conversationId: ConversationId }),
  },

  // L07 §3.4 (declared; produced from M4 with compaction)
  'context.near_limit': {
    producer: 'L07 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      sessionId: SessionId,
      conversationId: ConversationId,
      ratio: z.number().min(0).max(1),
    }),
  },

  // L08 §3.4
  'shell_job.started': {
    producer: 'L08 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({ jobId: idSchema('shj'), sessionId: SessionId, runId: RunId }),
  },
  'shell_job.exited': {
    producer: 'L08 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      jobId: idSchema('shj'),
      sessionId: SessionId,
      exitCode: z.number().int().nullable(),
      signal: z.string().max(16).nullable(),
      reason: z.enum(['exited', 'killed', 'timeout', 'core_restart']),
    }),
  },
  'tool.definition_changed': {
    producer: 'L08 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      name: ToolName,
      origin: z.enum(['native', 'mcp', 'integration', 'skill', 'fixture']),
      change: z.enum(['added', 'removed', 'schema', 'override']),
    }),
  },

  // L09 §3.4, L25 §3.4
  ...M3_GUARDRAIL_EVENTS,
} as const;
