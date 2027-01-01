import * as z from 'zod';
import { IntegrationIdSchema } from './agent-parts';
import { AccountIdSchema } from './integrations';

/**
 * What starts an automation or a routine (L18 §2.1, §3.2, §5.1, §5.5–§5.7, §9): the draft a client
 * sends and the trigger it reads back.
 */

export const TRIGGER_LIMITS = {
  labelMax: 80,
  cronMax: 200,
  tzMax: 64,
  filterMax: 512,
  catchUpMax: 10,
  scopeIds: 20,
} as const;

/** Five fields separated by spaces. The Core checks their values (`automation.invalid_cron`). */
export const CronSchema = z
  .string()
  .trim()
  .max(TRIGGER_LIMITS.cronMax)
  .regex(/^\S+(?:\s+\S+){4}$/);
/** An IANA zone. The Core checks that it exists (`automation.invalid_tz`). */
export const TimeZoneSchema = z.string().trim().min(1).max(TRIGGER_LIMITS.tzMax);
export const MissedPolicySchema = z.enum(['skip', 'run-once', 'catch-up']);
export const OverlapPolicySchema = z.enum(['skip', 'queue']);

/** `koda` or the integration whose events are watched (§5.7.1). */
export const EventSourceSchema = IntegrationIdSchema;
/** The vendor's own event name, such as `issues.opened`. */
export const EventNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[^\s\0]+$/);
export const EventFilterSchema = z.string().max(TRIGGER_LIMITS.filterMax);
/** How events arrive: `auto` uses a verified webhook, else polls (§5.7.2). */
export const EventDeliverySchema = z.enum(['auto', 'poll', 'webhook', 'stream']);

export const EVENT_SCOPE_KINDS = [
  'repository',
  'project',
  'team',
  'channel',
  'organization',
  'label',
  'account',
  'resource',
] as const;
export const EventScopeKindSchema = z.enum(EVENT_SCOPE_KINDS);
/** The resources a trigger watches (`event_scope`). No ids: every resource of that kind. */
export const EventScopeSchema = z.strictObject({
  kind: EventScopeKindSchema,
  ids: z.array(z.string().min(1).max(256)).max(TRIGGER_LIMITS.scopeIds),
  /** An extra vendor query, such as a Gmail search. */
  query: z.string().max(TRIGGER_LIMITS.filterMax).optional(),
});

/** Signatures `/hooks/<token>` accepts on an automation (§5.5). */
export const HookSchemeSchema = z.enum(['koda', 'standard', 'github']);

const TriggerLabel = z.string().max(TRIGGER_LIMITS.labelMax);
const CatchUp = z.int().min(1).max(TRIGGER_LIMITS.catchUpMax);

/** Draft defaults: `run-once`, 3, `skip` for a schedule and `queue` for the others, `auto`. */
export const TriggerInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('schedule'),
    label: TriggerLabel.optional(),
    cron: CronSchema,
    tz: TimeZoneSchema,
    missed: MissedPolicySchema.optional(),
    catchUpMax: CatchUp.optional(),
    overlap: OverlapPolicySchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('event'),
    label: TriggerLabel.optional(),
    source: EventSourceSchema,
    /** Absent: the integration's default account. */
    accountId: AccountIdSchema.optional(),
    event: EventNameSchema,
    scope: EventScopeSchema.optional(),
    delivery: EventDeliverySchema.optional(),
    filter: EventFilterSchema.optional(),
    /** The payload becomes the instruction. Only this computer may send it (§3.2). */
    payloadIsRequest: z.boolean().optional(),
    overlap: OverlapPolicySchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('webhook'),
    label: TriggerLabel.optional(),
    scheme: HookSchemeSchema.optional(),
    filter: EventFilterSchema.optional(),
    payloadIsRequest: z.boolean().optional(),
    overlap: OverlapPolicySchema.optional(),
  }),
]);

/** The stored trigger. `integrationId` is the draft's `source` (§9 keeps the UI's name). */
export const RoutineTriggerSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('schedule'),
    label: TriggerLabel,
    cron: z.string().max(TRIGGER_LIMITS.cronMax),
    tz: z.string().max(TRIGGER_LIMITS.tzMax),
    missed: MissedPolicySchema,
    catchUpMax: CatchUp,
    overlap: OverlapPolicySchema,
  }),
  z.strictObject({
    kind: z.literal('event'),
    label: TriggerLabel,
    integrationId: EventSourceSchema,
    accountId: AccountIdSchema.optional(),
    event: EventNameSchema,
    scope: EventScopeSchema.optional(),
    delivery: EventDeliverySchema,
    filter: EventFilterSchema,
    payloadIsRequest: z.boolean(),
    overlap: OverlapPolicySchema,
  }),
  z.strictObject({
    kind: z.literal('webhook'),
    label: TriggerLabel,
    scheme: HookSchemeSchema,
    filter: EventFilterSchema,
    payloadIsRequest: z.boolean(),
    overlap: OverlapPolicySchema,
  }),
]);

export type TriggerInput = z.infer<typeof TriggerInputSchema>;
export type RoutineTrigger = z.infer<typeof RoutineTriggerSchema>;
export type EventScope = z.infer<typeof EventScopeSchema>;
export type EventScopeKind = z.infer<typeof EventScopeKindSchema>;
export type EventDelivery = z.infer<typeof EventDeliverySchema>;
export type HookScheme = z.infer<typeof HookSchemeSchema>;
