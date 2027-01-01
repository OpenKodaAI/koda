import * as z from 'zod';
import { ErrorCodeSchema } from '../schemas/error';
import { idSchema } from '../schemas/ids';
import { AutomationIdSchema } from './automation-runs';
import { EventNameSchema, EventScopeKindSchema, EventSourceSchema } from './automation-trigger';
import { AccountIdSchema } from './integrations';
import { TaskSourceIdSchema } from './task-sync';
import { SecretIdSchema } from './vault';

/** Where integration events come from and how they reach Koda (L18 §2.3, §3.1, §4.5, §5.7, §5.16). */

const IsoTime = z.iso.datetime();

/** What a source still needs before its events arrive. */
export const EventNeedSchema = z.enum(['account', 'api-credential', 'reachable-address']);

/** `automations.eventCatalog`: one source and the events it offers. */
export const EventCatalogSourceSchema = z.strictObject({
  source: EventSourceSchema,
  accountIds: z.array(AccountIdSchema).max(200),
  paths: z.strictObject({ poll: z.boolean(), webhook: z.boolean() }),
  needs: EventNeedSchema.optional(),
  /** Its records do not say what changed, so a change is told from the second look at an item on (§5.7.3). */
  changesFromSecondObservation: z.boolean().optional(),
  /** Suggestions: Stripe and Postgres accept other names too. */
  events: z
    .array(
      z.strictObject({
        name: EventNameSchema,
        /** Names a filter can use. */
        fields: z.array(z.string().min(1).max(128)).max(100),
        /** The kind of resource to pick, `null` when there is none. */
        scope: EventScopeKindSchema.nullable(),
      }),
    )
    .max(500),
});
export const EventCatalogSchema = z.array(EventCatalogSourceSchema).max(100);

export const SubscriptionIdSchema = idSchema('evs');
export const SubscriptionStateSchema = z.enum(['pending', 'verified', 'failing']);
export const RegistrationSchema = z.enum(['koda', 'manual']);
/** `desktop`, or the host that receives for the automations installed on it (R82). */
export const EventReceiverSchema = z.union([
  z.literal('desktop'),
  z
    .string()
    .max(64)
    .regex(/^host:hst_[0-9A-Za-z]{1,40}$/),
]);

/** Signature schemes of `/events/<token>` (§5.5), one preset per vendor. */
export const SUBSCRIPTION_SCHEMES = [
  'koda',
  'standard',
  'github',
  'gitlab',
  'stripe',
  'linear',
  'slack',
  'sentry',
  'jira',
  'gmail-pubsub',
  'bitbucket',
  'google-channel',
  'notion',
  'asana',
  'clickup',
  'pagerduty',
  'intercom',
  'hubspot',
  'airtable',
  'trello',
  'dropbox',
  'zoom',
  'shopify',
  'vercel',
  'whatsapp',
] as const;
export const SubscriptionSchemeSchema = z.enum(SUBSCRIPTION_SCHEMES);

/** The watched resource as its source names it: `repo:<rep_id>`, `linear-team:<id>`. */
export const EventResourceSchema = z.string().min(1).max(512);

/** The address holds a token: every procedure that returns this shape is `sensitive`. */
export const EventSubscriptionSchema = z.strictObject({
  id: SubscriptionIdSchema,
  source: EventSourceSchema,
  accountId: AccountIdSchema,
  resource: EventResourceSchema,
  receiver: EventReceiverSchema,
  state: SubscriptionStateSchema,
  registration: RegistrationSchema,
  /** Null while no address reaches this computer. */
  url: z.string().max(2_048).nullable(),
  scheme: SubscriptionSchemeSchema,
  lastDeliveryAt: IsoTime.nullable(),
  lastError: ErrorCodeSchema.nullable(),
  usedBy: z.strictObject({
    automationIds: z.array(AutomationIdSchema).max(1_000),
    taskLinkIds: z.array(TaskSourceIdSchema).max(100),
  }),
});

/**
 * `eventSubscriptions.register`. In `manual` mode the person pastes the address at the vendor and,
 * when Koda chose the secret, reads it with `secrets.reveal` on `secretId`. The value is never here.
 */
export const RegisteredSubscriptionSchema = EventSubscriptionSchema.extend({
  events: z.array(EventNameSchema).max(500),
  secretId: SecretIdSchema.optional(),
  /** The vendor makes the secret: collect it with a Secure Form and `setSecret`. */
  needsSecret: z.boolean(),
});

export type EventNeed = z.infer<typeof EventNeedSchema>;
export type EventCatalogSource = z.infer<typeof EventCatalogSourceSchema>;
export type EventSubscription = z.infer<typeof EventSubscriptionSchema>;
export type RegisteredSubscription = z.infer<typeof RegisteredSubscriptionSchema>;
export type SubscriptionState = z.infer<typeof SubscriptionStateSchema>;
export type SubscriptionScheme = z.infer<typeof SubscriptionSchemeSchema>;
