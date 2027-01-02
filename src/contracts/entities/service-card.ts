import * as z from 'zod';
import {
  SERVICE_ACTIONS,
  SERVICE_ITEM_KINDS,
  SERVICE_ITEMS_MAX,
  SERVICE_OUTCOMES,
  SERVICE_PERSON_ROLES,
} from '../service-cards';

/**
 * The card of a service (L08 §9.4): what a tool of an integration found or did, as the service
 * itself said it. The Core builds it from the result of the call, never from words of the model. A
 * field that the service did not send is absent.
 */

const Label = z.string().min(1).max(200);
const Short = z.string().min(1).max(500);
const Count = z.number().int().min(0);
const IsoTime = z.iso.datetime();
const Https = z.url({ protocol: /^https$/ }).max(2_048);

/** An image that is in the Core. */
const StoredImageSchema = z
  .string()
  .regex(/^koda-blob:\/\/blb_[0-9a-f]{64}$/)
  .or(z.string().startsWith('data:image/').max(200_000));

export const ServiceActionSchema = z.enum(SERVICE_ACTIONS);

export const ServiceItemSchema = z.strictObject({
  kind: z.enum(SERVICE_ITEM_KINDS),
  /** The id at the service: what an action is done to, and what joins two answers about one item. */
  ref: z.string().min(1).max(512).optional(),
  /** What an action needs beside `ref`, such as the calendar of an event. Only the Core reads it. */
  data: z.record(z.string().min(1).max(40), z.string().min(1).max(4_000)).optional(),
  title: Short,
  /** The page of the item at the service. */
  url: Https.optional(),
  text: z.string().min(1).max(4_000).optional(),
  image: StoredImageSchema.optional(),
  /** An image the Core did not load: the click-to-load placeholder (L03 §5.10). */
  remoteImage: z.strictObject({ url: Https, host: z.string().min(1).max(253) }).optional(),
  /** The state in the words of the service, and how it looks. */
  state: z
    .strictObject({
      label: Label,
      tone: z.enum(['neutral', 'success', 'warning', 'danger', 'info', 'ai']),
    })
    .optional(),
  /** What people call it: `ENG-123`, `#42`. */
  key: Label.optional(),
  /** Where it is: a channel, a folder, a project, a calendar, a database. */
  place: Label.optional(),
  people: z
    .array(z.strictObject({ name: Label, role: z.enum(SERVICE_PERSON_ROLES) }))
    .max(20)
    .optional(),
  labels: z.array(Label).max(10).optional(),
  priority: Label.optional(),
  /** When it was sent, changed or happened; of an event, when it begins. */
  at: IsoTime.optional(),
  until: IsoTime.optional(),
  allDay: z.boolean().optional(),
  dueAt: IsoTime.optional(),
  location: Short.optional(),
  /** The address of the call of an event. */
  joinUrl: Https.optional(),
  unread: z.boolean().optional(),
  attachments: Count.optional(),
  mime: Label.optional(),
  sizeBytes: Count.optional(),
  folder: z.boolean().optional(),
  branch: Label.optional(),
  commit: Label.optional(),
  /** How often: events of an error, units of an order, stars. */
  count: Count.optional(),
  /** People that an error reached. */
  users: Count.optional(),
  views: Count.optional(),
  likes: Count.optional(),
  durationSeconds: Count.optional(),
  amount: z
    .strictObject({ value: z.number(), currency: z.string().regex(/^[A-Z]{3}$/) })
    .optional(),
  stock: z.number().int().optional(),
  email: Label.optional(),
  phone: Label.optional(),
  company: Label.optional(),
  media: z.enum(['image', 'video', 'audio', 'model']).optional(),
  /** 0 to 100, while the service still makes it. */
  progress: z.number().min(0).max(100).optional(),
  rows: z
    .strictObject({
      columns: z.array(Label).min(1).max(12),
      rows: z.array(z.array(z.string().max(300)).max(12)).max(20),
      total: Count.optional(),
    })
    .optional(),
  /** What the person can have Koda do to it, with their own account. */
  actions: z.array(ServiceActionSchema).max(6).optional(),
  /** The last of them that was done. */
  done: z.strictObject({ action: ServiceActionSchema, at: IsoTime }).optional(),
});

export const ServiceBlockSchema = z.strictObject({
  type: z.literal('service'),
  /** An entry of the catalogue: its logo and name are on the card. */
  integrationId: Label,
  accountId: Label.optional(),
  /** The call that filled the card last. */
  toolCallId: Label,
  outcome: z.enum(SERVICE_OUTCOMES),
  items: z.array(ServiceItemSchema).min(1).max(SERVICE_ITEMS_MAX),
  /** Items that the service named and the card has no room for. */
  more: Count.optional(),
});

export type ServiceItemEntity = z.infer<typeof ServiceItemSchema>;
export type ServiceBlockEntity = z.infer<typeof ServiceBlockSchema>;
