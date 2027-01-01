import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { ApprovalAnswerSchema } from '../entities/approval';
import { RuntimeEntrySchema } from '../entities/runtime-access';
import { ApprovalIdSchema } from '../entities/session';
import { AgentInputIdSchema, agentInputAnswer, isOneAnswer } from '../entities/tool';
import {
  ComputerSessionIdSchema,
  PageDialogSchema,
  TakeoverInputSchema,
} from '../entities/computer';
import { PrincipalSchema } from '../schemas/principal';
import { streamFrame } from '../rpc/feed';
import { hostAutonomy } from './hostlink-autonomy';
import { hostDevices } from './hostlink-devices';
import { hostRuns } from './hostlink-runs';
import {
  BlobIdSchema,
  CallIdSchema,
  ChunkSchema,
  CodeSchema,
  Count,
  LINK_LIMITS,
  Label,
  Ms,
  OkSchema,
  OwnedJson,
  RunRef,
  SwitchedHereSchema,
  pageOf,
} from './shared';

/**
 * `hostlink.*` (L24b §3.2): what the desktop asks of the Core of a host. With `system.v1.*` this is
 * the whole list: an operation without a row cannot be forwarded. Metadata: `meta.ts`.
 */
const none = z.strictObject({});

const expiredApproval = z.strictObject({
  approvalId: ApprovalIdSchema,
  controlId: CallIdSchema,
  by: PrincipalSchema,
});

export const hostlinkContract = {
  ...hostRuns,
  ...hostAutonomy,
  ...hostDevices,
  hello: oc
    .input(
      z.strictObject({
        contractVersion: Label,
        desktopVersion: Label,
        maxOfflineMs: Ms,
        idleExitMs: Ms,
        closedSessionRetentionMs: Ms,
      }),
    )
    .output(
      z.strictObject({
        changeSeqHead: Count,
        schemaVersion: Label,
        dataDirId: Label,
        killSwitch: z.boolean(),
        killSwitchHere: SwitchedHereSchema.optional(),
        offlinePausedRunIds: z.array(RunRef).max(1_000),
        vault: z.enum(['none', 'ok', 'key_file_insecure', 'host_key_mismatch', 'orphan_deleted']),
        quiesced: z.boolean(),
      }),
    ),
  killSwitch: oc
    .input(
      z.strictObject({
        engaged: z.boolean(),
        /** A release lifts what was engaged on the host itself up to this time (R5616). */
        seen: SwitchedHereSchema.optional(),
      }),
    )
    .output(OkSchema.extend({ pausedRunIds: z.array(RunRef).max(1_000) })),
  shutdown: oc.input(z.strictObject({ drain: z.boolean() })).output(OkSchema),
  blobs: {
    have: oc
      .input(z.strictObject({ ids: z.array(BlobIdSchema).max(1_000) }))
      .output(z.strictObject({ missing: z.array(BlobIdSchema).max(1_000) })),
    /** The digest is checked with the last piece. */
    put: oc
      .input(
        z.strictObject({ id: BlobIdSchema, offset: Count, chunk: ChunkSchema, final: z.boolean() }),
      )
      .output(OkSchema),
    read: oc
      .input(
        z.strictObject({ id: BlobIdSchema, offset: Count, length: pageOf(LINK_LIMITS.chunkBytes) }),
      )
      .output(z.strictObject({ chunk: ChunkSchema, final: z.boolean() })),
  },
  usage: {
    after: oc
      .input(z.strictObject({ cursor: Label.optional(), limit: pageOf(LINK_LIMITS.usagePage) }))
      .output(
        z.strictObject({
          /** Checked one by one, so a bad row does not hide the others (L21 §5.12). */
          rows: z.array(OwnedJson).max(LINK_LIMITS.usagePage),
          cursor: Label.nullable(),
        }),
      ),
  },
  approvals: {
    answer: oc
      .input(
        z.strictObject({
          approvalId: ApprovalIdSchema,
          answer: ApprovalAnswerSchema,
          answeredBy: PrincipalSchema,
          answeredAt: Ms,
        }),
      )
      .output(z.strictObject({ outcome: z.enum(['applied', 'expired', 'already_resolved']) })),
    /** What a person does about one that nobody answered in time (L09 §5.8.2 item 6). */
    retry: oc.input(expiredApproval).output(OkSchema),
    continueWithout: oc.input(expiredApproval).output(OkSchema),
  },
  /** What a person answers to a question of an agent (`ask_user`, `request_decision`). */
  inputs: {
    answer: oc
      .input(
        z
          .strictObject({
            requestId: AgentInputIdSchema,
            ...agentInputAnswer,
            answeredBy: PrincipalSchema,
          })
          .refine(isOneAnswer, { message: 'exactly one of optionId or values' }),
      )
      .output(z.strictObject({ outcome: z.enum(['applied', 'expired', 'already_answered']) })),
  },
  runtimes: {
    list: oc.input(none).output(z.strictObject({ entries: z.array(RuntimeEntrySchema).max(256) })),
  },
  workers: {
    result: oc
      .input(z.strictObject({ callId: CallIdSchema, workerRunId: RunRef, result: OwnedJson }))
      .output(OkSchema),
  },
  deferred: {
    flush: oc
      .input(z.strictObject({ limit: pageOf(LINK_LIMITS.flushPage), ackedSeq: Count }))
      .output(
        z.strictObject({
          replayed: Count,
          failed: z
            .array(z.strictObject({ callId: CallIdSchema, code: CodeSchema }))
            .max(LINK_LIMITS.flushPage),
          remaining: Count,
          storedThrough: Count,
        }),
      ),
  },
  computer: {
    /** Pictures of a take-over. Never kept, logged or mirrored on either side (L23 §5.11). */
    screencast: oc.input(z.strictObject({ sessionId: ComputerSessionIdSchema })).output(
      eventIterator(
        streamFrame(
          z.union([
            z.strictObject({
              jpeg: ChunkSchema,
              final: z.boolean(),
              width: z.int().min(1).max(16_384),
              height: z.int().min(1).max(16_384),
              seq: Count,
            }),
            /** What the page asks the person from now on: a browser of a host has no window (R5225). */
            z.strictObject({ dialog: PageDialogSchema.nullable(), fileRefused: z.boolean() }),
          ]),
          Count,
        ),
      ),
    ),
    input: oc
      .input(
        z.strictObject({
          sessionId: ComputerSessionIdSchema,
          inputId: CallIdSchema,
          event: TakeoverInputSchema,
        }),
      )
      .output(OkSchema),
    /**
     * "I'm done", Stop and Resume of a session on the host (L23 §5.8, §5.11). A session that has ended
     * answers `ok`: the desktop wants it over, and a repeat changes nothing.
     */
    control: oc
      .input(
        z.strictObject({
          sessionId: ComputerSessionIdSchema,
          controlId: CallIdSchema,
          action: z.enum(['done', 'stop', 'resume']),
        }),
      )
      .output(OkSchema),
  },
};
