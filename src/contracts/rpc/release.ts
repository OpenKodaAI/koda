import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import {
  CrashUploadStatusSchema,
  PerfMarkSchema,
  PerfReportSchema,
  PerfSampleSchema,
  RemovalResultSchema,
  UpdateRecoverySchema,
  UpdateStateSchema,
} from '../entities/release';
import { PathGrantSchema } from '../schemas/path-grant';
import {
  commandInput,
  commandResult,
  OkSchema,
  StreamIdSchema,
  snapshotStreamFrame,
} from './common';

/** Updates, removal and crash reports (L29 §3), and the numbers of the Core (L27 §3). */

const NoInput = z.strictObject({});
const Subscribe = z.strictObject({ streamId: StreamIdSchema.optional() });
/** Counts the frames of one subscription. */
const Cursor = z.int().min(0);

export const updatesContract = {
  /** The state now, and again after each change. */
  status: oc
    .input(Subscribe)
    .output(eventIterator(snapshotStreamFrame(UpdateStateSchema, Cursor, UpdateStateSchema))),
  /**
   * `installAnyway` forgets that somebody went back from the version of the feed, so it is offered
   * again (L29 §4.1). Errors: `update.off`, `update.network`, `update.verify_failed`.
   */
  check: oc
    .input(commandInput({ installAnyway: z.boolean().default(false) }))
    .output(commandResult(UpdateStateSchema)),
  /** Answers when the download began. Errors: `update.network`, `update.verify_failed`, `update.wrong_mode`. */
  download: oc.input(commandInput({})).output(commandResult(UpdateStateSchema)),
  /**
   * Koda quits and installs. `force` follows the answer of a person in the gate of L01 §5.5. Errors:
   * `update.not_ready`, `app.runs_active`, `update.wrong_mode`.
   */
  install: oc
    .input(commandInput({ force: z.boolean().default(false) }))
    .output(commandResult(OkSchema)),
  /** Errors: `update.not_available`. */
  openDownloadPage: oc.input(commandInput({})).output(commandResult(OkSchema)),
  /** What "Go back" would do (L29 §5.5). `null`: there is no copy from before the update. */
  recovery: oc.input(NoInput).output(z.strictObject({ recovery: UpdateRecoverySchema.nullable() })),
  /**
   * Puts the database of the previous version back and opens its download page. Then Koda quits,
   * because this version would change that database again. Errors: `update.no_recovery`.
   */
  goBack: oc
    .input(commandInput({ version: UpdateRecoverySchema.shape.previousVersion }))
    .output(commandResult(OkSchema)),
};

export const diagnosticsContract = {
  perf: oc.input(NoInput).output(PerfReportSchema),
  /** One sample a second. */
  perfLive: oc
    .input(Subscribe)
    .output(eventIterator(snapshotStreamFrame(PerfSampleSchema, Cursor, PerfSampleSchema))),
  /** A moment of the interface: `atMs` is Unix time. */
  mark: oc
    .input(commandInput({ name: PerfMarkSchema, atMs: z.number().min(0) }))
    .output(commandResult(OkSchema)),
};

/** The part of `app.*` that L29 owns. */
export const releaseAppContract = {
  /**
   * L29 §5.9.1. `pick` opens the folder dialog here. A copy with crash dumps asks first, with the
   * words of `privacy.export_dumps_risk`. Errors: `app.export_failed`, `path.grant_invalid`.
   */
  exportDiagnostics: oc
    .input(
      commandInput({
        destination: z.union([PathGrantSchema, z.strictObject({ pick: z.literal(true) })]),
        includeCrashDumps: z.boolean().default(false),
      }),
    )
    .output(
      commandResult(
        z.strictObject({
          path: z.string().min(1).max(4_096),
          files: z.array(z.string().min(1).max(512)).max(1_000),
        }),
      ),
    ),
  crashUploadStatus: oc.input(NoInput).output(CrashUploadStatusSchema),
  /** The very text that a report has, for an error that did not happen (L29 §5.9.2). */
  previewCrashEnvelope: oc
    .input(NoInput)
    .output(z.strictObject({ envelope: z.string().min(1).max(65_536) })),
  /** L29 §5.11. A window asks for a yes first. Errors: `app.runs_active`. */
  prepareRemoval: oc
    .input(commandInput({ wipeData: z.boolean(), forgetHosts: z.boolean() }))
    .output(commandResult(RemovalResultSchema)),
};
