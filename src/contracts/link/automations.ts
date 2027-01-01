import * as z from 'zod';
import { AutomationIdSchema, AutomationRunSchema } from '../entities/automation-runs';
import { HookSchemeSchema, RoutineTriggerSchema } from '../entities/automation-trigger';
import { DestinationSchema, PausedReasonSchema, PrecheckSchema } from '../entities/automations';
import { InstallIdSchema } from '../entities/hosts';
import { idSchema } from '../schemas/ids';
import { AccountIdSchema } from '../entities/integrations';
import { BundleAccountSchema, blobsOfTemplate, RunTemplateV1Schema } from './run-bundle';
import { MemoryIdSchema, MemoryTextSchema } from '../entities/memory';
import { KnowledgeIdSchema } from '../entities/knowledge';
import { ModelIdSchema } from '../entities/model';
import { PermissionModeSchema } from '../entities/common';
import {
  AgentRef,
  BlobIdSchema,
  Count,
  CredentialRefSchema,
  Label,
  Ms,
  Sha256Schema,
  Text,
} from './shared';

/** Automations that a host runs by itself (L18 §5.13, L24b §5.33.4). */

const Generation = z.int().min(1);
const Rev = z.int().min(1);
const source = { source: Label, accountId: AccountIdSchema.or(z.literal('')) };

/** What one side already handled for an automation, so the other does not do it again. */
export const HandledEntrySchema = z.discriminatedUnion('form', [
  z.strictObject({ form: z.literal('key'), ...source, dedupKey: Text(512), at: Ms }),
  /** A source whose keys belong to one receiver: what changed, never its key. */
  z.strictObject({
    form: z.literal('value'),
    ...source,
    itemId: Text(512),
    field: Label,
    toValue: Text(1_024).nullable(),
    at: Ms,
  }),
  z.strictObject({
    form: z.literal('delivery'),
    deliveryId: Text(256),
    outcome: z.enum(['accepted', 'filtered']),
    at: Ms,
  }),
]);

export const AutomationIntakeV1Schema = z.strictObject({
  automationId: AutomationIdSchema,
  lastScheduledAt: Ms.nullable(),
  /** At most 30 days. */
  handled: z.array(HandledEntrySchema).max(50_000),
  cursors: z
    .array(
      z.strictObject({
        ...source,
        resource: Text(512),
        cursor: Text(8_192).nullable(),
        etag: Text(1_024).optional(),
        /** Item to version, so the first look does not see old items as new ones. */
        vendorVersions: z.record(Text(512), Text(512)),
      }),
    )
    .max(256),
  /** The moment the host stopped the install, or the moment of the seed. */
  firedThrough: Ms.nullable(),
});

export const AutomationSpecV1Schema = z.strictObject({
  v: z.literal(1),
  automationId: AutomationIdSchema,
  agentId: AgentRef.nullable(),
  rev: Rev,
  name: Label,
  prompt: Text(20_000),
  trigger: RoutineTriggerSchema,
  destination: DestinationSchema,
  modelId: ModelIdSchema.optional(),
  maxRunSeconds: z.int().min(1),
  maxRunsPerHour: z.int().min(1),
  skipIfUnchanged: z.boolean(),
  precheck: PrecheckSchema.optional(),
  authorKind: z.enum(['user', 'agent']),
  originModeCap: PermissionModeSchema.optional(),
  chainDepth: Count,
  /** Text the previous runs left for the next one, and whether outside content touched it. */
  handoff: z
    .strictObject({ text: Text(200_000), tainted: z.boolean(), after: Ms.nullable() })
    .optional(),
  /** Agents that `@Agent` in the text of the user makes a target (L19 §5.4). */
  delegateAgentIds: z.array(AgentRef).max(64),
  /** The notes of the agent, for a search without this desktop (L11 §5.10). */
  memorySnapshot: z
    .array(MemoryTextSchema.extend({ id: MemoryIdSchema, updatedAt: Ms, pinned: z.boolean() }))
    .max(2_000),
  /** Only with "Copy knowledge": a file of each item, with its passages (L13 §5.10). */
  knowledge: z
    .strictObject({
      /** Whether a run begins with what fits its words (L13 §5.6). */
      atStart: z.boolean(),
      items: z
        .array(z.strictObject({ itemId: KnowledgeIdSchema, name: Label, blobId: BlobIdSchema }))
        .max(5_000),
    })
    .optional(),
  webhook: z
    .strictObject({ scheme: HookSchemeSchema, secretRef: CredentialRefSchema.optional() })
    .optional(),
  intake: AutomationIntakeV1Schema.optional(),
});

/** Why the desktop wants an install the way it is (L18 §5.13.4). */
export const DesiredReasonSchema = z.union([PausedReasonSchema, Label]);

export const InstallDesiredV1Schema = z.strictObject({
  installId: InstallIdSchema,
  automationId: AutomationIdSchema,
  generation: Generation,
  desired: z.enum(['installed', 'paused', 'removed']),
  reason: DesiredReasonSchema.optional(),
  rev: Rev,
  templateSha256: Sha256Schema,
  /** Occurrences up to here belong to the desktop. */
  resumeAfter: Ms.nullable(),
  leaseUntil: Ms.nullable(),
});

export const InstallObservedV1Schema = z.strictObject({
  installId: InstallIdSchema,
  generationApplied: Count,
  state: z.enum(['active', 'paused', 'removed', 'tombstoned', 'unknown']),
  rev: Rev.optional(),
  /** `failures`, `lease_expired`, `orphan_stopped`, or the reason the desktop gave. */
  pausedReason: Label.optional(),
  lastScheduledAt: Ms.optional(),
  nextRunAt: Ms.optional(),
  consecutiveFailures: Count.optional(),
  leaseUntil: Ms.nullable().optional(),
  /** Where the listener of the host takes the webhook of this install, with the token it gave. */
  webhookPath: Text(512).startsWith('/hooks/').optional(),
  /** A run of a removed install has not ended, so more of it comes. */
  running: z.literal(true).optional(),
  /** Why this one could not be applied. The others were. */
  error: Label.optional(),
  intake: AutomationIntakeV1Schema.optional(),
});

/**
 * What only the trigger needs (L18 §5.13.3, R82): the account whose events it follows, which the
 * agent may not be allowed to use, and the webhooks that the vendor posts to this host.
 */
export const InstallTriggerV1Schema = z.strictObject({
  account: BundleAccountSchema.optional(),
  /**
   * The separate API credential of that account, for a source whose API takes no other (L16 §5.13).
   * The account has no credentials then. `origins`: the only places it may go to.
   */
  api: z
    .strictObject({
      ref: CredentialRefSchema,
      scopes: z.array(Text(200)).max(64),
      origins: z.array(Text(2_048)).max(16),
    })
    .optional(),
  /**
   * The repositories that it follows (R5133). The host has no copy of them, so this is the only
   * place that says where they are.
   */
  repositories: z
    .array(
      z.strictObject({
        id: idSchema('rep'),
        provider: z.enum(['github', 'gitlab', 'bitbucket']),
        host: Text(255).min(1),
        /** With its owner. */
        path: Text(1_024).min(3),
        format: z.enum(['sha1', 'sha256']),
        branch: Text(1_024).min(1),
      }),
    )
    .max(256)
    .optional(),
  receivers: z
    .array(
      z.strictObject({
        ...source,
        resource: Text(512),
        token: Text(200),
        scheme: Label,
        secretRef: CredentialRefSchema.optional(),
      }),
    )
    .max(256),
});

/** Everything of an install that `templateSha256` names. What changes while it is away is not in it. */
export const InstallContentV1Schema = z.strictObject({
  spec: AutomationSpecV1Schema.omit({ intake: true, handoff: true }),
  template: RunTemplateV1Schema,
  delegateTemplates: z
    .array(z.strictObject({ agentId: AgentRef, template: RunTemplateV1Schema }))
    .max(64),
  trigger: InstallTriggerV1Schema,
});

/** The bytes that are on the host before the content of an install (`hostlink.blobs.put`). */
export function blobsOfContent({ spec, template, delegateTemplates }: InstallContentV1): string[] {
  const templates = [template, ...delegateTemplates.map((one) => one.template)];
  return [
    ...new Set([
      ...templates.flatMap(blobsOfTemplate),
      ...(spec.knowledge?.items ?? []).map(({ blobId }) => blobId),
    ]),
  ];
}

/** A run the host started by itself, with what makes it unique (L24b §5.33.9). */
export const HostAutomationRunSchema = z.strictObject({
  run: AutomationRunSchema,
  installId: InstallIdSchema,
  generation: Generation,
  occurrenceKey: Text(512).nullable(),
});

export type AutomationIntakeV1 = z.infer<typeof AutomationIntakeV1Schema>;
export type AutomationSpecV1 = z.infer<typeof AutomationSpecV1Schema>;
export type InstallContentV1 = z.infer<typeof InstallContentV1Schema>;
export type InstallTriggerV1 = z.infer<typeof InstallTriggerV1Schema>;
export type InstallDesiredV1 = z.infer<typeof InstallDesiredV1Schema>;
export type InstallObservedV1 = z.infer<typeof InstallObservedV1Schema>;
