import { WORK_ROWS } from '../work-rows';
import * as z from 'zod';
import { ErrorCodeSchema, MessageRefSchema } from '../schemas/error';
import { idSchema } from '../schemas/ids';
import {
  COMPUTER_ACTION_CLASSES,
  COMPUTER_END_REASONS,
  COMPUTER_KINDS,
  COMPUTER_PAUSES,
  COMPUTER_STATES,
} from '../views/computer';
import { ComputerSessionIdSchema, ComputerTakeoverSchema } from './computer';
import { ServiceBlockSchema } from './service-card';
import { BlobIdSchema } from './storage';
import { BlobUrlSchema } from './uploads';

/**
 * The 31 `MessageBlock` types (L06 §5.11, `views/chat.ts`) as Zod schemas, so `messages.*` and
 * `sessions.events` outputs are validated at the boundary. The view types in `views/chat.ts` stay
 * the UI's; `m3-entities.test.ts` checks the block set and the image-source rule. Image sources
 * are `data:` or `koda-blob://` URLs (L08 §9.3, L03 media rules), never a remote URL.
 */

const Id = z.string().min(1).max(128);
const Short = z.string().max(500);
const Label = z.string().max(200);
const Long = z.string().max(65_536);
const IsoTime = z.iso.datetime();
const Count = z.number().int().min(0);
const Tone = z.enum(['neutral', 'success', 'warning', 'danger', 'info', 'ai']);

/** `data:` (inline) or `koda-blob://<blb_id>` (L08 §9.3); anything else renders the placeholder. */
export const BlockImageSrcSchema = z
  .string()
  .max(2_000_000)
  .refine((v) => v.startsWith('data:') || v.startsWith('koda-blob://'), 'data: or koda-blob://');

/**
 * A remote image the Core did not load (L03 §5.10: its host is not on `media_allowlist`, or the
 * run is tainted). The renderer shows the "Load image from <host>" placeholder with Load once and
 * Always load from this host; nothing is fetched until the person clicks.
 */
export const RemoteImageSchema = z.object({
  url: z
    .string()
    .max(2_048)
    .regex(/^https?:\/\//),
  host: z.string().min(1).max(253),
});

/** `MediaItem.src` of an item that is only a `remote` placeholder (an empty `data:` URL). */
export const REMOTE_IMAGE_PLACEHOLDER_SRC = 'data:,';

const BlockIcon = z.enum([
  'file',
  'doc',
  'sheet',
  'slides',
  'image',
  'video',
  'code',
  'link',
  'task',
  'pull-request',
  'issue',
  'pipeline',
  'calendar',
  'mail',
  'person',
  'location',
  'package',
  'chart',
  'book',
  'bug',
  'rocket',
]);
const BlockVisual = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('icon'), icon: BlockIcon }),
  z.object({ kind: z.literal('brand'), brand: Label }),
  z.object({ kind: z.literal('agent'), agentId: Id }),
  z.object({ kind: z.literal('person'), name: Label }),
]);
const BlockAction = z.object({ label: Label, href: z.string().max(2_048).optional() });

export const LinkPreviewSchema = z.object({
  url: z.string().max(2_048),
  site: Label,
  title: Short,
  description: Short.optional(),
  image: BlockImageSrcSchema.optional(),
  /** `og:image` of a host not allow-listed: shown as the click-to-load placeholder (L03 §5.10). */
  remoteImage: RemoteImageSchema.optional(),
  imageAlt: Short.optional(),
  favicon: BlockImageSrcSchema.optional(),
  brand: Label.optional(),
  author: Label.optional(),
  publishedAt: IsoTime.optional(),
  video: z.object({ durationSeconds: Count }).optional(),
});

const MediaItem = z.object({
  id: Id,
  /** `REMOTE_IMAGE_PLACEHOLDER_SRC` when the item is only a `remote` placeholder. */
  src: BlockImageSrcSchema,
  /** A remote image not loaded: the click-to-load placeholder (L03 §5.10). */
  remote: RemoteImageSchema.optional(),
  alt: Short,
  width: Count,
  height: Count,
  video: z.object({ durationSeconds: Count }).optional(),
});

const CardItem = z.object({
  id: Id,
  title: Short,
  description: Short.optional(),
  meta: Short.optional(),
  image: BlockImageSrcSchema.optional(),
  /** A cover image of a host not allow-listed: the click-to-load placeholder (L03 §5.10). */
  remoteImage: RemoteImageSchema.optional(),
  visual: BlockVisual.optional(),
  action: BlockAction.optional(),
});

const ListItem = z.object({
  id: Id,
  title: Short,
  secondary: Short.optional(),
  meta: Short.optional(),
  visual: BlockVisual.optional(),
  action: BlockAction.optional(),
  checked: z.boolean().optional(),
});

const StatItem = z.object({
  label: Label,
  value: Label,
  delta: z
    .object({
      value: Label,
      direction: z.enum(['up', 'down', 'flat']),
      good: z.boolean().optional(),
    })
    .optional(),
  trend: z.array(z.number()).max(200).optional(),
  hint: Short.optional(),
});

const DiffFile = z.object({
  path: z.string().max(4_096),
  previousPath: z.string().max(4_096).optional(),
  status: z.enum(['modified', 'added', 'deleted', 'renamed']),
  language: Label,
  added: Count,
  removed: Count,
  hunks: z
    .array(
      z.object({
        header: Short,
        lines: z
          .array(
            z.object({
              kind: z.enum(['context', 'add', 'del']),
              oldNumber: Count.optional(),
              newNumber: Count.optional(),
              content: z.string().max(10_000),
            }),
          )
          .max(5_000),
      }),
    )
    .max(500),
});

/** `FormField` (L08 §9.3): `secret` is write-only and travels through `secrets.submitRequested`. */
export const FormFieldKindSchema = z.enum([
  'text',
  'textarea',
  'select',
  'radio',
  'checkbox',
  'number',
  'date',
  'toggle',
  'secret',
]);
const FormField = z.object({
  id: Id,
  kind: FormFieldKindSchema,
  dateTime: z.boolean().optional(),
  label: Label,
  placeholder: Short.optional(),
  help: Short.optional(),
  required: z.boolean().optional(),
  options: z
    .array(z.object({ value: Label, label: Label, description: Short.optional() }))
    .max(50)
    .optional(),
  defaultValue: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
});

/** `ToolCall` row of a `work` block (L08 §9.1); `label` is translated from `labelKey` by L30. */
export const ToolCallKindSchema = z.enum([
  'read',
  'edit',
  'create',
  'delete',
  'run',
  'search',
  'web',
  'think',
  'tool',
]);
export const ToolCallRowSchema = z.object({
  id: Id,
  kind: ToolCallKindSchema,
  label: Label,
  /** The message key the view mapper translates into `label` (L08 §9.3 item 3). */
  labelKey: z.string().max(200).optional(),
  target: z.string().max(512).optional(),
  status: z.enum(['running', 'done', 'failed']),
  added: Count.optional(),
  removed: Count.optional(),
  output: z.string().max(2_000).optional(),
  /** Of an action in the browser or on the screen: what it does there, and the picture after it. */
  actionClass: z.enum(COMPUTER_ACTION_CLASSES).optional(),
  frame: BlobIdSchema.optional(),
});
export type ToolCallRowEntity = z.infer<typeof ToolCallRowSchema>;

/** What one step changes in its `work` block (`message.work_updated`, L06 §3.4). */
export const WorkChangeSchema = z.object({
  /** Replaces the row with this id, or comes last. */
  call: ToolCallRowSchema.optional(),
  /** The row that goes away. With `call`, that row takes its place. */
  removed: Id.optional(),
  status: z.enum(['running', 'done']),
  durationSeconds: Count,
});
export type WorkChange = z.infer<typeof WorkChangeSchema>;

const t = <T extends string>(type: T) => z.literal(type);

export const AudioBlockSchema = z.object({
  type: t('audio'),
  title: Short,
  durationSeconds: Count,
  waveform: z.array(z.number()).max(1_000),
  blobId: BlobIdSchema.optional(),
  transcript: Long.optional(),
  src: BlobUrlSchema.optional(),
});

/**
 * The blocks that an agent may put into a message itself, such as with `channel_result`. The card of
 * a service is not one of them: its buttons act on an account of the person, so only the Core makes
 * it, from what the service said (L08 §9.4).
 */
export const AgentBlockSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('mcp-app'),
    serverId: idSchema('mcp'),
    resourceUri: z.string().min(1).max(8192),
    frameBlobId: BlobIdSchema,
    connectDomains: z.array(z.string().min(1).max(2048)).max(64).optional(),
    toolCallId: Id.optional(),
  }),
  z.object({ type: t('text'), markdown: Long }),
  z.object({ type: t('code'), language: Label, code: Long, filename: Short.optional() }),
  z.object({ type: t('diff'), file: DiffFile }),
  z.object({ type: t('images'), images: z.array(MediaItem).max(50) }),
  AudioBlockSchema,
  LinkPreviewSchema.extend({ type: t('link'), layout: z.enum(['large', 'compact']).optional() }),
  z.object({ type: t('links'), links: z.array(LinkPreviewSchema).max(20) }),
  z.object({
    type: t('cards'),
    title: Short.optional(),
    layout: z.enum(['grid', 'carousel']),
    cards: z.array(CardItem).max(50),
  }),
  z.object({
    type: t('list'),
    title: Short.optional(),
    items: z.array(ListItem).max(200),
    limit: Count.optional(),
  }),
  z.object({ type: t('stats'), title: Short.optional(), items: z.array(StatItem).max(24) }),
  z.object({
    type: t('file'),
    name: Short,
    sizeBytes: Count,
    mime: Label,
    /** The bytes as they were. Absent on blocks written before it: they only name the file. */
    blobId: BlobIdSchema.optional(),
  }),
  z.object({
    type: t('table'),
    columns: z.array(Label).max(50),
    rows: z.array(z.array(z.string().max(2_000)).max(50)).max(1_000),
    caption: Short.optional(),
  }),
  z.object({
    type: t('chart'),
    title: Short,
    description: Short.optional(),
    chart: z.enum(['line', 'bar', 'area', 'donut']),
    stacked: z.boolean().optional(),
    series: z
      .array(
        z.object({
          name: Label,
          values: z.array(z.number()).max(1_000),
          brand: Label.optional(),
        }),
      )
      .max(20),
    labels: z.array(Label).max(1_000),
    unit: Label.optional(),
    format: z.enum(['number', 'percent', 'currency', 'tokens']).optional(),
  }),
  z.object({
    type: t('decision'),
    id: Id,
    expiresAt: IsoTime.nullable().optional(),
    closedReason: z.enum(['expired', 'cancelled']).optional(),
    title: Short,
    description: Short.optional(),
    details: z
      .array(z.object({ label: Label, value: z.string().max(2_000) }))
      .max(20)
      .optional(),
    options: z
      .array(
        z.object({
          id: Id,
          label: Label,
          description: Short.optional(),
          tone: Tone.optional(),
          recommended: z.boolean().optional(),
        }),
      )
      .max(8),
    resolvedOptionId: Id.optional(),
  }),
  z.object({
    type: t('form'),
    id: Id,
    expiresAt: IsoTime.nullable().optional(),
    closedReason: z.enum(['expired', 'cancelled']).optional(),
    title: Short,
    description: Short.optional(),
    fields: z.array(FormField).max(20),
    submitLabel: Label,
    submitted: z.boolean().optional(),
    /**
     * An agent-origin Secure Form (`request_secret`, L03 §5.4): the exact origin the value may be
     * sent to and the agent that asked, shown to the person before they type the secret.
     */
    targetOrigin: z.string().max(500).optional(),
    requestingAgentId: Id.optional(),
  }),
  z.object({ type: t('task'), taskId: Id }),
  /** Agents that an agent made for the person (L19 §3.5). */
  z.object({ type: t('agents'), agentIds: z.array(Id).min(1).max(20) }),
  /** A channel that an agent made or invited others to (L19 §3.5). */
  z.object({ type: t('channel'), conversationId: Id }),
  z.object({ type: t('pull-request'), repoId: Id, number: Count }),
  z.object({ type: t('ci'), repoId: Id, pipelineId: Id }),
  z.object({ type: t('issue'), repoId: Id, number: Count }),
  z.object({ type: t('artifact'), artifactId: Id, agentId: Id }),
  z.object({
    type: t('sources'),
    sources: z
      .array(
        LinkPreviewSchema.pick({
          title: true,
          url: true,
          site: true,
          brand: true,
          favicon: true,
        }).extend({
          ref: z
            .string()
            .regex(/^k[0-9]+$/)
            .optional(),
        }),
      )
      .max(50),
  }),
  z.object({
    type: t('memory'),
    text: Long,
    memoryId: Id.optional(),
    approvalId: Id.optional(),
    status: z.enum(['saved', 'updated', 'pending', 'rejected']).optional(),
    warning: z.literal('memory.pin_limit').optional(),
  }),
  z.object({
    type: t('error'),
    /** Only blocks written before `message` have these words (L06 §9). */
    title: Short,
    detail: Long,
    retryable: z.boolean(),
    code: ErrorCodeSchema.optional(),
    message: MessageRefSchema.optional(),
  }),
  z.object({
    type: t('work'),
    durationSeconds: Count,
    status: z.enum(['running', 'done']),
    calls: z.array(ToolCallRowSchema).max(WORK_ROWS),
  }),
  z.object({
    type: t('worker'),
    event: z.enum(['started', 'update', 'finished', 'failed', 'stopped', 'cancelled']),
    /** The controls of the card (L19 §9). Absent on blocks written before M7. */
    workerId: Id.optional(),
    /** The worker's own conversation, opened read-only. */
    workerConversationId: Id.optional(),
    /** Started by a host after its caller had gone on (L19 §5.4). */
    detached: z.boolean().optional(),
    name: Label,
    providerId: Id,
    model: Label.optional(),
    conversationId: Id.optional(),
    at: IsoTime,
    summary: Long.optional(),
  }),
  z.object({
    type: t('plan'),
    title: Short,
    steps: z
      .array(z.object({ label: Short, status: z.enum(['pending', 'active', 'done']) }))
      .max(50),
  }),
  /** The browser or the screen while an agent uses it (L23 §9). One block for each session. */
  z.object({
    type: t('computer'),
    computerSessionId: ComputerSessionIdSchema,
    kind: z.enum(COMPUTER_KINDS),
    state: z.enum(COMPUTER_STATES),
    agentId: Id,
    pausedBy: z.enum(COMPUTER_PAUSES).optional(),
    takeover: ComputerTakeoverSchema.optional(),
    endReason: z.enum(COMPUTER_END_REASONS).optional(),
    lastFrame: BlobIdSchema.optional(),
  }),
]);

export const MessageBlockSchema = z.discriminatedUnion('type', [
  ...AgentBlockSchema.options,
  /** What a tool of an integration found or did (L08 §9.4). */
  ServiceBlockSchema,
]);

export const MESSAGE_BLOCK_TYPES = MessageBlockSchema.options.map((o) => o.shape.type.value);

export type MessageBlockEntity = z.infer<typeof MessageBlockSchema>;
export type FormFieldKind = z.infer<typeof FormFieldKindSchema>;
export type ToolCallKind = z.infer<typeof ToolCallKindSchema>;
