import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import * as views from '../views/computer';
import { ConversationIdSchema } from './conversation';
import { RunIdSchema } from './session';
import { BlobIdSchema } from './storage';

/** The browser and computer use (L23 §3.1, §9). The lists are in `views/computer.ts`. */

export const ComputerSessionIdSchema = idSchema('cus');
export const BrowserProfileIdSchema = idSchema('bpr');
export const {
  BROWSER_PROFILE_CHANGES,
  COMPUTER_ACTION_CLASSES,
  COMPUTER_END_REASONS,
  COMPUTER_KINDS,
  COMPUTER_PERMISSIONS,
} = views;

const IsoTime = z.iso.datetime();
const Count = z.int().min(0);
const Size = z.int().min(1).max(32_768);
const MessageKey = z.string().min(1).max(200);
const PageUrl = z.string().min(1).max(8_192);
/** Pictures leave the Core as bytes, never as an address (L23 §5.8). */
const Jpeg = z.base64().max(4 * 1024 * 1024);

export const ComputerActionClassSchema = z.enum(views.COMPUTER_ACTION_CLASSES);
export const ComputerPermissionSchema = z.enum(views.COMPUTER_PERMISSIONS);
export const ComputerPermissionStateSchema = z.enum(views.COMPUTER_PERMISSION_STATES);

export const ComputerTakeoverSchema = z.strictObject({
  reasonKey: MessageKey,
  reason: z.string().min(1).max(500).optional(),
  url: PageUrl.optional(),
  requestedAt: IsoTime,
  expiresAt: IsoTime,
});

export const ComputerSessionViewSchema = z.strictObject({
  id: ComputerSessionIdSchema,
  kind: z.enum(views.COMPUTER_KINDS),
  state: z.enum(views.COMPUTER_STATES),
  agentId: idSchema('agt'),
  runId: RunIdSchema,
  conversationId: ConversationIdSchema,
  profileId: BrowserProfileIdSchema.optional(),
  hostId: idSchema('hst').optional(),
  url: PageUrl.optional(),
  askEveryAction: z.boolean(),
  actionCount: Count,
  startedAt: IsoTime,
  pausedBy: z.enum(views.COMPUTER_PAUSES).optional(),
  takeover: ComputerTakeoverSchema.optional(),
  endedAt: IsoTime.optional(),
  endReason: z.enum(views.COMPUTER_END_REASONS).optional(),
});
export type ComputerSessionView = z.infer<typeof ComputerSessionViewSchema>;

export const BrowserProfileNameSchema = z.string().trim().min(1).max(60);

export const BrowserProfileViewSchema = z.strictObject({
  id: BrowserProfileIdSchema,
  kind: z.enum(views.BROWSER_PROFILE_KINDS),
  name: BrowserProfileNameSchema.optional(),
  agentId: idSchema('agt').optional(),
  hostId: idSchema('hst').optional(),
  engine: z.enum(views.BROWSER_ENGINES),
  sizeBytes: Count,
  lastUsedAt: IsoTime.optional(),
  missing: z.boolean(),
  inUse: z.boolean(),
});
export type BrowserProfileView = z.infer<typeof BrowserProfileViewSchema>;

export const ComputerPermissionsSchema = z.strictObject({
  screen: ComputerPermissionStateSchema,
  accessibility: ComputerPermissionStateSchema,
});

export const ComputerStatusSchema = z.strictObject({
  browser: z.strictObject({
    enabled: z.boolean(),
    engine: z.enum(views.BROWSER_ENGINES),
    /** The chosen engine starts. */
    engineInstalled: z.boolean(),
    /** This build knows a Chromium for this system (L23 §5.1). */
    installable: z.boolean(),
    installing: z.strictObject({ pct: z.number().min(0).max(100).nullable() }).optional(),
    /** Why the last install failed: `params.reason` of `computer.install_failed`. */
    installFailed: z.enum(['download', 'checksum', 'unpack', 'launch', 'unavailable']).optional(),
    /** Browsers of the person that were found here. */
    channels: z.array(z.enum(['chrome', 'msedge'])).max(2),
  }),
  desktop: z.strictObject({
    enabled: z.boolean(),
    experimental: z.literal(true),
    platformSupport: z.enum(views.DESKTOP_SUPPORT),
    permissions: ComputerPermissionsSchema,
    hotkeyRegistered: z.boolean(),
    /** The driver died three times in ten minutes. Koda has to start again (L23 §6). */
    needsRelaunch: z.boolean(),
  }),
  /** Newest first. */
  live: z.array(ComputerSessionViewSchema).max(64),
});
export type ComputerStatus = z.infer<typeof ComputerStatusSchema>;

export const ComputerFrameSchema = z.strictObject({
  /** The action in its session. */
  n: z.int().min(1),
  at: IsoTime,
  class: ComputerActionClassSchema,
  action: z.string().min(1).max(64),
  result: z.enum(['ok', 'denied', 'error']),
  /** False: the action never had a picture, for example because the person denied it. */
  hadPicture: z.boolean(),
  /** Null: no picture, or with `hadPicture` one that is no longer kept (L23 §5.10). */
  frame: BlobIdSchema.nullable(),
});

/** At most 640 px wide. It is not stored. */
export const ComputerLiveFrameSchema = z.strictObject({
  jpeg: Jpeg,
  at: IsoTime,
  widthPx: Size,
  heightPx: Size,
});

/** What a page asks in a window of the browser. The texts are those of the page. */
export const PageDialogSchema = z.strictObject({
  id: z.string().min(1).max(64),
  kind: z.enum(['alert', 'confirm', 'prompt', 'beforeunload']),
  text: z.string().max(2_000),
  /** What the field of a `prompt` holds at first. */
  defaultText: z.string().max(2_000).optional(),
});
export type PageDialog = z.infer<typeof PageDialogSchema>;

/** `jpeg` is null for every viewer after the first (R4452). Never stored or logged. */
export const TakeoverFrameSchema = z.strictObject({
  jpeg: Jpeg.nullable(),
  at: IsoTime,
  widthPx: Size,
  heightPx: Size,
  /**
   * Of a browser without a window, for the first viewer: the question that is open now (R5225). The
   * page shows no new picture until it has its answer, so `jpeg` can be null beside it.
   */
  dialog: PageDialogSchema.optional(),
  /** The page asked for a file during this take-over and got none: only the agent gives files. */
  fileRefused: z.literal(true).optional(),
});

const Modifiers = z.array(z.enum(['alt', 'control', 'meta', 'shift'])).max(4);
/** A point of the picture of `computer.takeover.view`. */
const point = { x: z.number().min(0).max(32_768), y: z.number().min(0).max(32_768) };

export const TakeoverInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('mouse'),
    type: z.enum(['move', 'down', 'up']),
    ...point,
    button: z.enum(['none', 'left', 'middle', 'right']),
    clickCount: z.int().min(0).max(3),
    modifiers: Modifiers,
  }),
  z.strictObject({
    kind: z.literal('wheel'),
    ...point,
    deltaX: z.number().min(-10_000).max(10_000),
    deltaY: z.number().min(-10_000).max(10_000),
    modifiers: Modifiers,
  }),
  z.strictObject({
    kind: z.literal('key'),
    type: z.enum(['down', 'up']),
    key: z.string().min(1).max(32),
    code: z.string().max(32),
    /** What the key writes. */
    text: z.string().max(32).optional(),
    modifiers: Modifiers,
  }),
  /** Text from the clipboard or from an input method. */
  z.strictObject({ kind: z.literal('text'), text: z.string().min(1).max(2_000) }),
  /** The answer to the `dialog` with this id. Any other id does nothing. */
  z.strictObject({
    kind: z.literal('dialog'),
    id: z.string().min(1).max(64),
    accept: z.boolean(),
    /** For a `prompt` that is accepted. */
    text: z.string().max(2_000).optional(),
  }),
]);
export type TakeoverInput = z.infer<typeof TakeoverInputSchema>;
