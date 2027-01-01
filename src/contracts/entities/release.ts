import * as z from 'zod';
import { KodaErrorSchema } from '../schemas/error';
import { REMOVAL_STEPS, UPDATE_MODES } from '../views/release';

/** Updates, diagnostics and removal (L27 §3, L29 §3). */

const IsoTime = z.iso.datetime();
const Bytes = z.int().min(0);
const Ms = z.number().min(0);
/** SemVer without build data: `1.4.0`, `1.5.0-beta.2`. */
export const AppVersionSchema = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
/** Built from the constant address of the repository, and never read from a feed (L29 §7). */
const PageUrl = z.url({ protocol: /^https$/ }).max(2_048);

const notes = {
  mode: z.enum(UPDATE_MODES),
  stale: z.boolean().optional(),
  rolledBack: AppVersionSchema.optional(),
};
const installs = { ...notes, mode: z.literal('install'), version: AppVersionSchema };

export const UpdateStateSchema = z.discriminatedUnion('state', [
  z.strictObject({
    ...notes,
    state: z.enum(['idle', 'checking', 'up-to-date']),
    checkedAt: IsoTime.optional(),
  }),
  z.strictObject({
    ...notes,
    state: z.literal('available'),
    version: AppVersionSchema,
    notesUrl: PageUrl,
    pageUrl: PageUrl,
    sizeBytes: Bytes.optional(),
  }),
  z.strictObject({ ...installs, state: z.literal('downloading'), pct: z.number().min(0).max(100) }),
  z.strictObject({ ...installs, state: z.literal('ready') }),
  z.strictObject({ ...notes, state: z.literal('error'), error: KodaErrorSchema }),
  z.strictObject({ state: z.literal('off'), reason: z.literal('dev-build') }),
]);

export const UpdateRecoverySchema = z.strictObject({
  version: AppVersionSchema,
  previousVersion: AppVersionSchema,
  updatedAt: IsoTime,
  backupBytes: Bytes,
});

/** L27 §2: one sample a second for ten minutes, and the last slow operations. */
export const PERF_SAMPLES_MAX = 600;
export const SLOW_OPERATIONS_MAX = 200;
export const PerfSampleSchema = z.strictObject({
  at: IsoTime,
  eventLoopP99Ms: Ms,
  eventLoopMaxMs: Ms,
  cpuPct: z.number().min(0),
  rssBytes: Bytes,
  heapUsedBytes: Bytes,
  dbWriteMaxMs: Ms,
  dbStatementsSlow: Bytes,
});
export const SlowOperationSchema = z.strictObject({
  at: IsoTime,
  kind: z.enum(['sql', 'rpc', 'task']),
  name: z.string().min(1).max(200),
  ms: Ms,
});
export const PerfReportSchema = z.strictObject({
  samples: z.array(PerfSampleSchema).max(PERF_SAMPLES_MAX),
  slow: z.array(SlowOperationSchema).max(SLOW_OPERATIONS_MAX),
});
/** `interactive`, `first-paint`, `route:/inbox`. Never a value that a person wrote. */
export const PerfMarkSchema = z.string().regex(/^[a-z][a-z0-9:/_-]{0,63}$/);

export const CrashUploadStatusSchema = z.strictObject({
  enabled: z.boolean(),
  endpointHost: z.string().min(1).max(253).optional(),
  queued: Bytes,
  lastSentAt: IsoTime.optional(),
  lastError: z.strictObject({ status: z.int().min(100).max(599).nullable() }).optional(),
});
/** Main sends the reports, so it knows these (L29 §5.9.2). */
export const CrashSenderSchema = CrashUploadStatusSchema.omit({
  enabled: true,
  endpointHost: true,
});

export const RemovalResultSchema = z.strictObject({
  steps: z
    .array(z.strictObject({ key: z.enum(REMOVAL_STEPS), ok: z.boolean() }))
    .max(REMOVAL_STEPS.length),
});

export type PerfReport = z.infer<typeof PerfReportSchema>;
export type CrashSender = z.infer<typeof CrashSenderSchema>;
export type RemovalResult = z.infer<typeof RemovalResultSchema>;
