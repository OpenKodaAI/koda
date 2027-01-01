import { AutomationIdSchema, AutomationRunSchema } from '@koda/contracts/entities/automation-runs';
import {
  HookSchemeSchema,
  RoutineTriggerSchema,
} from '@koda/contracts/entities/automation-trigger';
import { DestinationSchema, PrecheckSchema } from '@koda/contracts/entities/automations';
import { PermissionModeSchema } from '@koda/contracts/entities/common';
import { MemoryTextSchema } from '@koda/contracts/entities/memory';
import { InstructionSourceSchema } from '@koda/contracts/entities/session';
import { idSchema } from '@koda/contracts/schemas/ids';
import * as z from 'zod';
import { HOME_TOOLS } from './ports';

/**
 * What this computer and a host tell each other about an automation (L18 §5.13.2, §5.13.3). Both
 * directions are data of another machine, so both are parsed. M10 carries the same shapes.
 */

export const HANDLED_MAX = 50_000;
export const HANDLED_DAYS = 30;

const text = (max: number) => z.string().max(max);
const Ms = z.int().min(0);
const Count = z.int().min(0);
const Label = z.string().min(1).max(200);
const agentId = idSchema('agt');
const at = { source: Label, accountId: idSchema('acc').or(z.literal('')) };

export const HandledEntrySchema = z.discriminatedUnion('form', [
  z.strictObject({ form: z.literal('key'), ...at, dedupKey: text(512), at: Ms }),
  z.strictObject({
    form: z.literal('value'),
    ...at,
    itemId: text(512),
    field: Label,
    /** The JSON of the value, or `sha256:<hex>` of it when it is longer than this field takes. */
    toValue: text(1_024).nullable(),
    at: Ms,
  }),
  z.strictObject({
    form: z.literal('delivery'),
    deliveryId: text(256),
    outcome: z.enum(['accepted', 'filtered']),
    at: Ms,
  }),
]);

export const AutomationIntakeV1Schema = z.strictObject({
  automationId: AutomationIdSchema,
  lastScheduledAt: Ms.nullable(),
  handled: z.array(HandledEntrySchema).max(HANDLED_MAX),
  cursors: z
    .array(
      z.strictObject({
        ...at,
        resource: text(512),
        cursor: text(8_192).nullable(),
        etag: text(1_024).optional(),
        vendorVersions: z.record(text(512), text(512)),
      }),
    )
    .max(256),
  /** The moment the host stopped, or the moment of the seed. */
  firedThrough: Ms.nullable(),
});

export const AutomationSpecV1Schema = z.strictObject({
  v: z.literal(1),
  automationId: AutomationIdSchema,
  agentId: agentId.nullable(),
  rev: z.int().min(1),
  name: Label,
  prompt: text(20_000),
  trigger: RoutineTriggerSchema,
  destination: DestinationSchema,
  modelId: z.string().min(1).max(200).optional(),
  maxRunSeconds: z.int().min(1),
  maxRunsPerHour: z.int().min(1),
  skipIfUnchanged: z.boolean(),
  precheck: PrecheckSchema.optional(),
  authorKind: z.enum(['user', 'agent']),
  originModeCap: PermissionModeSchema.optional(),
  chainDepth: Count,
  handoff: z
    .strictObject({ text: text(200_000), tainted: z.boolean(), after: Ms.nullable() })
    .optional(),
  delegateAgentIds: z.array(agentId).max(64),
  memorySnapshot: z
    .array(MemoryTextSchema.extend({ id: idSchema('mem'), updatedAt: Ms, pinned: z.boolean() }))
    .max(2_000),
  knowledge: z
    .strictObject({
      atStart: z.boolean(),
      /** The passages of each are a file, which is made when it is sent. */
      items: z
        .array(z.strictObject({ itemId: idSchema('kno'), name: Label, version: text(64) }))
        .max(5_000),
    })
    .optional(),
  webhook: z.strictObject({ scheme: HookSchemeSchema, secretRef: text(200).optional() }).optional(),
  intake: AutomationIntakeV1Schema.optional(),
});

/** One install in the answer of the reconcile call (L24b §5.33.4). */
export const ObservedSchema = z.strictObject({
  automationId: AutomationIdSchema,
  state: z.enum(['active', 'paused', 'removed', 'tombstoned', 'unknown']),
  pausedReason: z.string().min(1).max(200).optional(),
  lastScheduledAt: Ms.optional(),
  consecutiveFailures: Count.optional(),
  /** The host stopped by itself and starts from now (L24b §4.8 rule 2). */
  resumed: z.boolean().optional(),
  intake: AutomationIntakeV1Schema.optional(),
});

/** One row of the run sync (L24b §5.33.9). */
export const HostRunSchema = z.strictObject({
  run: AutomationRunSchema,
  occurrenceKey: text(512).nullable(),
});

export const RecordedSchema = z.strictObject({
  seq: z.int().min(1).optional(),
  recordedAt: Ms,
  taint: z.enum(['clean', 'exposed', 'tainted']),
  /** What tainted it. The link of M10 does not name them, and then the host stands for them. */
  sources: z.array(text(200)).max(50).default(['host']),
  instructionSource: InstructionSourceSchema,
  unattended: z.boolean().default(true),
  mode: PermissionModeSchema,
  chainDepth: Count,
  waits: z.boolean().default(false),
});

export const HomeCallSchema = z.strictObject({
  hostId: idSchema('hst'),
  callId: z.string().min(1).max(128),
  rootRunId: idSchema('run'),
  runId: idSchema('run'),
  tool: z.enum(HOME_TOOLS),
  input: z.unknown(),
  replay: RecordedSchema.optional(),
});

/** What was answered to a call, as it is read again from the database. */
export const HomeAnswerSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('done'), output: z.unknown(), untrusted: z.boolean() }),
  z.strictObject({ status: z.literal('pending_approval'), output: z.unknown() }),
  z.strictObject({
    status: z.literal('worker'),
    workerRunId: z.string(),
    sessionId: z.string(),
    where: z.enum(['host', 'desktop']),
  }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.string(),
    params: z.record(z.string(), z.string().or(z.number())).optional(),
  }),
  z.strictObject({ status: z.literal('needs_user'), code: z.string().optional() }),
  z.strictObject({ status: z.literal('discarded') }),
]);

export type HandledEntry = z.infer<typeof HandledEntrySchema>;
export type AutomationIntakeV1 = z.infer<typeof AutomationIntakeV1Schema>;
export type AutomationSpecV1 = z.infer<typeof AutomationSpecV1Schema>;
export type HostObserved = z.infer<typeof ObservedSchema>;
export type HostRun = z.infer<typeof HostRunSchema>;
