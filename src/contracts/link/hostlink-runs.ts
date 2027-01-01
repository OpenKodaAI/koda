import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { ApprovalSchema } from '../entities/approval';
import { TaintStateSchema } from '../entities/guardrails';
import { InstallIdSchema } from '../entities/hosts';
import { InstructionSourceSchema, MessageIdSchema, RunStateSchema } from '../entities/session';
import { SessionEventItemSchema } from '../entities/session-events';
import { streamFrame } from '../rpc/feed';
import { PrincipalSchema } from '../schemas/principal';
import { LinkInputSchema, RunBundleV1Schema } from './run-bundle';
import {
  AgentRef,
  CallIdSchema,
  Count,
  CredentialKindSchema,
  CredentialRefSchema,
  LINK_LIMITS,
  LinkArtifactSchema,
  LinkFileSchema,
  MESSAGE_FILES,
  Micro,
  Ms,
  OkSchema,
  pageOf,
  RunRef,
  SessionRef,
  Sha256Schema,
  SwitchedHereSchema,
  Text,
} from './shared';

/** Runs on a host and the events of their sessions (L24b §3.2, §5.16, §5.24). */
const hostSessionId = SessionRef;
const runId = RunRef;
const controlId = CallIdSchema;

export const RunHeaderSchema = z.strictObject({
  /** Given in the transaction that creates the run, so no run exists there without a header. */
  runSeq: z.int().min(1),
  runId,
  rootRunId: RunRef,
  parentRunId: RunRef.optional(),
  kind: z.enum(['root', 'sub', 'worker', 'autonomous']),
  agentId: AgentRef,
  hostSessionId,
  state: RunStateSchema,
  installId: InstallIdSchema.optional(),
  occurrenceKey: Text(512).optional(),
  /** Of an `autonomous` run: whose words it follows. */
  instructionSource: InstructionSourceSchema.optional(),
  createdAt: Ms,
  endedAt: Ms.optional(),
});

/** An event of the log there. The files of a new message and what an agent made come with it (R4879, R4909). */
export const MirroredEventSchema = SessionEventItemSchema.extend({
  principal: PrincipalSchema,
  files: z.array(LinkFileSchema).max(MESSAGE_FILES).optional(),
  artifacts: z.array(LinkArtifactSchema).max(200).optional(),
}).strict();

const credential = z.strictObject({
  ref: CredentialRefSchema,
  kind: CredentialKindSchema,
  value: Text(65_536),
  expiresAt: Ms.optional(),
  /** Counted from the moment the host receives it, by its own clock (L24b §5.20). */
  ttlMs: z.int().min(1).max(LINK_LIMITS.fillTtlMs).optional(),
  fillCallId: CallIdSchema.optional(),
});

export const hostRuns = {
  runs: {
    after: oc.input(z.strictObject({ after: Count, limit: pageOf(LINK_LIMITS.runsPage) })).output(
      z.strictObject({
        runs: z.array(RunHeaderSchema).max(LINK_LIMITS.runsPage),
        more: z.boolean(),
      }),
    ),
    /** Errors: `host.run_tombstoned`, `host.bundle_too_large`, `host.provider_unreachable`. */
    start: oc
      .input(z.strictObject({ bundle: RunBundleV1Schema }))
      .output(
        z.strictObject({ hostSessionId, accepted: z.literal(true), bundleSha256: Sha256Schema }),
      ),
    /** Values stay in memory. A `vault-fill` names its call and its life, and nothing else does. */
    credentials: oc
      .input(
        z.strictObject({
          runId,
          credentials: z
            .array(
              credential.refine(
                (item) =>
                  (item.kind === 'vault-fill') ===
                  (item.ttlMs !== undefined && item.fillCallId !== undefined),
              ),
            )
            .max(512),
        }),
      )
      .output(OkSchema),
    control: oc
      .input(
        z.discriminatedUnion('action', [
          z.strictObject({ action: z.literal('stop'), runId, controlId }),
          z.strictObject({ action: z.literal('pause'), runId, controlId }),
          z.strictObject({ action: z.literal('resume'), runId, controlId }),
          z.strictObject({ action: z.literal('promote'), runId, controlId }),
          z.strictObject({
            action: z.literal('steer'),
            runId,
            controlId,
            payload: LinkInputSchema,
          }),
        ]),
      )
      .output(OkSchema.extend({ known: z.boolean() })),
    /** Null when no budget of the desktop limits the run any more (R4950). */
    budget: oc
      .input(z.strictObject({ runId, periodCapMicroUsd: Micro.nullable() }))
      .output(OkSchema),
  },
  sessions: {
    watch: oc.input(z.strictObject({ after: Count })).output(
      eventIterator(
        streamFrame(
          z.strictObject({
            changeSeq: Count,
            runsHead: Count,
            sessions: z
              .array(z.strictObject({ hostSessionId, lastSeq: Count, taint: TaintStateSchema }))
              .max(1_000),
            usageHead: Count,
            /** The last run of an installed automation that ended there (`automations.runsAfter`). */
            automationRunsHead: Count,
            /** Copies of what waits for an answer there (L24b §4.7). */
            approvals: z.array(ApprovalSchema).max(1_000),
            /** The kill switch of the host, also when a paired device engaged it (R5430). */
            killSwitch: z.boolean().optional(),
            killSwitchHere: SwitchedHereSchema.optional(),
          }),
          Count,
        ),
      ),
    ),
    /**
     * A gap, a repeated number or an id that is not of this host refuses the page (L24b §5.27).
     * The host names the numbers whose event it removed itself, so they are no gap (R4880).
     */
    events: oc
      .input(z.strictObject({ hostSessionId, after: Count, limit: pageOf(LINK_LIMITS.eventsPage) }))
      .output(
        z.strictObject({
          events: z.array(MirroredEventSchema).max(LINK_LIMITS.eventsPage),
          skipped: z.array(z.tuple([Count, Count])).max(LINK_LIMITS.eventsPage + 1),
          lastSeq: Count,
          more: z.boolean(),
        }),
      ),
    ack: oc.input(z.strictObject({ hostSessionId, seq: Count })).output(OkSchema),
    close: oc.input(z.strictObject({ hostSessionId, delete: z.boolean() })).output(OkSchema),
    /**
     * Where the files stood at a message. The desktop makes a worktree from it when a person
     * forks there. Null when nothing was kept (R4884).
     */
    checkpoint: oc
      .input(z.strictObject({ hostSessionId, messageId: MessageIdSchema }))
      .output(z.strictObject({ ref: Text(1_024).nullable() })),
    rewind: oc
      .input(
        z.strictObject({
          hostSessionId,
          controlId,
          toMessageId: MessageIdSchema,
          files: z.enum(['restore', 'keep']),
          /** The answers to a `rewind.conflict`, as in `sessions.rewind`. */
          force: z.boolean().optional(),
          expectedConflictDigest: Text(128).optional(),
        }),
      )
      .output(
        z.strictObject({
          newHostSessionId: SessionRef,
          composerText: Text(1_048_576),
          restoredPaths: z.array(Text(4_096)).max(10_000),
          skippedPaths: z.array(Text(4_096)).max(10_000),
        }),
      ),
  },
  messages: {
    delete: oc
      .input(z.strictObject({ hostSessionId, controlId, messageId: MessageIdSchema }))
      .output(OkSchema),
    /** The reaction of the person. Sent again it changes nothing, so it needs no name (R4882). */
    react: oc
      .input(
        z.strictObject({
          hostSessionId,
          messageId: MessageIdSchema,
          emoji: z.string().min(1).max(32),
          on: z.boolean(),
        }),
      )
      .output(OkSchema),
  },
  queue: {
    continue: oc.input(z.strictObject({ hostSessionId, controlId })).output(OkSchema),
  },
};

export type MirroredEvent = z.infer<typeof MirroredEventSchema>;
export type RunHeader = z.infer<typeof RunHeaderSchema>;
