import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { CodeLabelSchema } from '../entities/code';
import { NeedsYouCountSchema, NeedsYouItemSchema } from '../entities/inbox';
import {
  AgentLiveItemSchema,
  StatusSnapshotSchema,
  SYNC_JOB_KINDS,
  StatusWatchItemSchema,
} from '../entities/status';
import { TodayUsageSchema } from '../entities/usage';
import type { ProcedureMeta } from '../procedure-meta';
import { ProcessRowSchema } from '../entities/reports';
import { idSchema } from '../schemas/ids';
import {
  CursorSchema,
  OkSchema,
  StreamIdSchema,
  commandInput,
  commandResult,
  page,
} from './common';

/**
 * Live facts at M3: `agents.live` (L10 §3.3), `usage.today` (L21 §3), `status.*` (L22 §3.2) and
 * `needsYou.*` (L25 §3.1, pulled into M3 with the projection; Q5). M8 adds `status.syncNow`,
 * `status.openPort` and `status.processes`; the rest of `usage.*` is in `reports.ts`.
 * Their metadata is in `report-meta.ts`.
 */

const ClientId = z.string().min(1).max(64);
const ProjectFocusSchema = z
  .strictObject({
    repoId: idSchema('rep'),
    number: z.int().positive().optional(),
    pipelineId: CodeLabelSchema.regex(/^[^\p{Cc}]+$/u).optional(),
  })
  .refine((target) => target.number === undefined || target.pipelineId === undefined);
export type ProjectFocus = z.infer<typeof ProjectFocusSchema>;
const Focus = z.strictObject({
  project: ProjectFocusSchema.optional(),
  conversationId: idSchema('cnv').optional(),
  worktreeId: z.string().max(64).optional(),
});

/** `agents.live` (≤ 1 item per agent per 250 ms) — errors: none. */
export const agentsLive = oc
  .input(
    z.strictObject({
      after: z.number().int().min(0).optional(),
      streamId: StreamIdSchema.optional(),
    }),
  )
  .output(eventIterator(AgentLiveItemSchema));

/** `usage.today` — errors: none. */
export const today = oc.input(z.strictObject({})).output(TodayUsageSchema);

/** `status.snapshot` — errors: none. */
export const snapshot = oc
  .input(z.strictObject({ focus: Focus.optional() }))
  .output(StatusSnapshotSchema);

/** `status.watch` (`full` first, then `patch`) — errors: `status.too_many_subscribers`. */
export const watch = oc
  .input(
    z.strictObject({
      clientId: ClientId,
      focus: Focus.optional(),
      visible: z.boolean(),
      focused: z.boolean(),
      after: z.number().int().min(0).optional(),
      streamId: StreamIdSchema.optional(),
    }),
  )
  .output(eventIterator(StatusWatchItemSchema));

/** `status.setFocus` — errors: none. */
export const setFocus = oc
  .input(commandInput({ clientId: ClientId, ...Focus.shape }))
  .output(commandResult(OkSchema));

/** `status.setVisibility` (`detail` is honoured for local clients only) — errors: none. */
export const setVisibility = oc
  .input(
    commandInput({
      clientId: ClientId,
      visible: z.boolean(),
      focused: z.boolean(),
      detail: z.literal('memory').nullable().optional(),
    }),
  )
  .output(commandResult(OkSchema));

/**
 * `status.syncNow`: every job, or the jobs of these kinds. A job that ran in the last 30 seconds
 * does not start again. Errors: none.
 */
export const syncNow = oc
  .input(commandInput({ kinds: z.array(z.enum(SYNC_JOB_KINDS)).min(1).max(7).optional() }))
  .output(commandResult(z.strictObject({ started: z.int().min(0) })));

/**
 * `status.openPort` in the browser. A port of a host is brought to this computer first (L24b §5.9)
 * — errors: `status.port_not_listed`, and those of `hosts.forwards.open`.
 */
export const openPort = oc
  .input(
    commandInput({
      port: z.int().min(1).max(65_535),
      hostId: z.string().min(1).max(64).optional(),
    }),
  )
  .output(commandResult(OkSchema));

/** `status.processes`, the 50 that use most memory — errors: none. */
export const processes = oc.input(z.strictObject({})).output(z.array(ProcessRowSchema).max(50));

/** `needsYou.list` (oldest `pendingSince` first) — errors: none. */
export const needsYouList = oc
  .input(
    z.strictObject({
      cursor: CursorSchema.optional(),
      limit: z.number().int().min(1).max(100).default(50),
    }),
  )
  .output(page(NeedsYouItemSchema, 100));

/** `needsYou.count` — errors: none. */
export const needsYouCount = oc.input(z.strictObject({})).output(NeedsYouCountSchema);

export const liveContract = {
  usage: { today },
  status: { snapshot, watch, setFocus, setVisibility, syncNow, openPort, processes },
  needsYou: { list: needsYouList, count: needsYouCount },
};

const SINCE = '0.4';
const read = { kind: 'query', access: 'remote-allowed', scope: 'read', since: SINCE } as const;
/**
 * Per-client presentation state (focus, visibility): writes nothing durable, like `streams.ack`,
 * so a device with `read` may send it.
 */
const clientState = {
  kind: 'command',
  access: 'remote-allowed',
  scope: 'read',
  since: SINCE,
  idempotent: true,
  allowedWhileDraining: true,
  allowedAtCriticalDisk: true,
  maxInputBytes: 4_096,
} as const;

export const liveMeta = {
  'agents.live': { kind: 'stream', access: 'remote-allowed', scope: 'read', since: SINCE },
  'usage.today': { ...read, topics: () => ['usage'] },
  'status.snapshot': { ...read, topics: () => ['status'] },
  'status.watch': { kind: 'stream', access: 'remote-allowed', scope: 'read', since: SINCE },
  'status.setFocus': clientState,
  'status.setVisibility': clientState,
  'needsYou.list': { ...read, topics: () => ['inbox'] },
  'needsYou.count': { ...read, topics: () => ['inbox'] },
} as const satisfies Record<string, ProcedureMeta>;
