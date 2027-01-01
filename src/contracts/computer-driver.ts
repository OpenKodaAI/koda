import * as z from 'zod';

/**
 * Messages of the computer driver, the process that moves the pointer and presses the keys
 * (L23 §5.4, §5.7). The Core talks to it over the port of `computerDriver.port`. Main talks to it
 * over the channel of the process, so the stop path and the check of an injected click work while
 * the Core is busy. The driver receives no secret, except the restore token of the Wayland portal.
 */

/** One `type` request. Between two of them the Core looks for a stop and for the person. */
export const TYPE_CHUNK = 50;
/** How far from an injected event a click or an input still counts as injected. */
export const INJECTION_WINDOW_MS = 100;

export const INPUT_BACKENDS = ['robotjs', 'wayland-portal', 'uinput', 'koda-desk'] as const;
export const InputBackendSchema = z.enum(INPUT_BACKENDS);
export type InputBackend = z.infer<typeof InputBackendSchema>;

const Coordinate = z.number().min(-65_536).max(65_536);
/** In the unit of the driver: points on macOS, pixels elsewhere. */
export const DriverPointSchema = z.strictObject({ x: Coordinate, y: Coordinate });
export type DriverPoint = z.infer<typeof DriverPointSchema>;
export const PointerButtonSchema = z.enum(['left', 'right', 'middle']);
export type PointerButton = z.infer<typeof PointerButtonSchema>;
/** Lower-case names, modifiers first: `['control', 'shift', 't']`. */
export const ChordSchema = z.array(z.string().min(1).max(32)).min(1).max(6);

const Scroll = z.int().min(-10_000).max(10_000);
const RequestId = z.int().min(1);
const Token = z.string().min(1).max(4_096);

export const DriverRequestSchema = z.discriminatedUnion('op', [
  /** Opens the input device. A portal asks the person here. */
  z.strictObject({
    id: RequestId,
    op: z.literal('open'),
    backend: InputBackendSchema,
    restoreToken: Token.optional(),
  }),
  z.strictObject({ id: RequestId, op: z.literal('cursor') }),
  z.strictObject({ id: RequestId, op: z.literal('move'), to: DriverPointSchema }),
  z.strictObject({
    id: RequestId,
    op: z.literal('click'),
    at: DriverPointSchema,
    button: PointerButtonSchema,
    count: z.int().min(1).max(3),
  }),
  z.strictObject({
    id: RequestId,
    op: z.enum(['down', 'up']),
    at: DriverPointSchema,
    button: PointerButtonSchema,
  }),
  z.strictObject({
    id: RequestId,
    op: z.literal('drag'),
    from: DriverPointSchema,
    to: DriverPointSchema,
  }),
  z.strictObject({
    id: RequestId,
    op: z.literal('scroll'),
    at: DriverPointSchema,
    dx: Scroll,
    dy: Scroll,
  }),
  z.strictObject({
    id: RequestId,
    op: z.literal('type'),
    text: z
      .string()
      .min(1)
      .max(TYPE_CHUNK * 2),
    delayMs: z.int().min(0).max(50),
  }),
  z.strictObject({ id: RequestId, op: z.literal('key'), chord: ChordSchema }),
  z.strictObject({ id: RequestId, op: z.literal('releaseAll') }),
  /** What the driver did and what the system saw, for the check of L23 §5.7. */
  z.strictObject({ id: RequestId, op: z.literal('activity') }),
]);
export type DriverRequest = z.infer<typeof DriverRequestSchema>;

export const DRIVER_ERRORS = [
  'computer.driver_failed',
  'computer.self_target',
  'computer.target_elevated',
  'computer.unsupported',
] as const;

/** What an `op` answers in `value`. The rest answer nothing. */
export const DriverOpenedSchema = z.strictObject({
  /** The portal gives a new one each time. */
  restoreToken: Token.optional(),
  /** The size of the stream the person chose, in pixels. Only of a portal. */
  stream: z
    .strictObject({ widthPx: z.int().min(1), heightPx: z.int().min(1), displayId: z.string() })
    .optional(),
});
export const DriverActivitySchema = z.strictObject({
  /** Epoch ms of the last injected event. */
  lastInjectedAt: z.number().min(0).nullable(),
  cursor: DriverPointSchema.nullable(),
});
export type DriverActivity = z.infer<typeof DriverActivitySchema>;

export const DriverReplySchema = z.discriminatedUnion('ok', [
  z.strictObject({ id: RequestId, ok: z.literal(true), value: z.unknown() }),
  z.strictObject({ id: RequestId, ok: z.literal(false), code: z.enum(DRIVER_ERRORS) }),
]);
export type DriverReply = z.infer<typeof DriverReplySchema>;

/**
 * Sent once and without being asked, before the driver leaves: the person ended the sharing, or the
 * portal or the compositor went away. The session ends, and it is no death of the driver (L23 §6).
 */
export const DriverNoticeSchema = z.strictObject({ type: z.literal('closed') });
export type DriverNotice = z.infer<typeof DriverNoticeSchema>;

const Bounds = z.strictObject({
  x: Coordinate,
  y: Coordinate,
  width: z.number().min(0).max(65_536),
  height: z.number().min(0).max(65_536),
});

/** Main to the driver. A port comes with `attach`. */
export const MainToDriverSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('attach') }),
  /**
   * Every window of Koda in the unit of the driver, on each change (L23 §5.7). It never passes
   * through the Core. `bounds: null`: this system tells no window where it is.
   */
  z.strictObject({
    type: z.literal('computer.windows'),
    bounds: z.array(Bounds).max(256).nullable(),
    /** One of them receives the keys. */
    focused: z.boolean(),
  }),
  /** Step 2 of the stop path. Answered with `released`. */
  z.strictObject({ type: z.literal('releaseAll') }),
  z.strictObject({ type: z.literal('wasInjected'), id: RequestId, at: z.number().min(0) }),
  /** Moves the pointer by nothing and reads it back. */
  z.strictObject({ type: z.literal('selfTest'), id: RequestId }),
]);
export type MainToDriver = z.infer<typeof MainToDriverSchema>;

export const DriverToMainSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('released') }),
  z.strictObject({ type: z.literal('wasInjected'), id: RequestId, injected: z.boolean() }),
  z.strictObject({ type: z.literal('selfTest'), id: RequestId, ok: z.boolean() }),
]);
export type DriverToMain = z.infer<typeof DriverToMainSchema>;
