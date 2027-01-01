import * as z from 'zod';
import { COMPUTER_PERMISSIONS } from './views/computer';
import { idSchema } from './schemas/ids';

/** Messages between main and the Core for computer use (L01 §3.6, L23). Part of `host-bridge.ts`. */

const TIMEOUT_MS = 10_000;
const NoParams = z.strictObject({});
const Ok = z.object({ ok: z.literal(true) });
const MessageKey = z.string().min(1).max(200);
const ComputerSessionId = idSchema('cus');
const DisplayId = z.string().min(1).max(64);
const Pixels = z.int().min(1).max(32_768);
const ApprovalIds = z.array(idSchema('apr')).max(32);
const Permission = z.enum(COMPUTER_PERMISSIONS);
/** What the system says. The self-test finds a stale grant (L23 §5.4). */
const PermissionFlag = z.enum(['granted', 'denied', 'not-determined', 'restricted', 'unsupported']);
const IndicatorText = {
  agentName: z.string().min(1).max(200),
  /** The current action, or null between two. */
  actionKey: MessageKey.nullable(),
};
export const DisplaySchema = z.strictObject({
  id: DisplayId,
  label: z.string().max(200),
  primary: z.boolean(),
  /** The corner in the space of the driver. */
  x: z.number(),
  y: z.number(),
  widthPx: Pixels,
  heightPx: Pixels,
  scale: z.number().min(0.25).max(16),
});
export type Display = z.infer<typeof DisplaySchema>;
/** Raw pixels, so that main encodes nothing on its thread. */
const Bitmap = z.instanceof(Uint8Array).refine((v) => v.byteLength <= 512 * 1024 * 1024);

export const COMPUTER_TO_CORE_CALLS = {
  /**
   * L23 §5.7: main already stopped the driver. The Core ends every session, and main kills
   * the browsers it knows when no answer comes in a second.
   */
  'computer.stopped': {
    params: z.strictObject({ by: z.enum(['hotkey', 'indicator', 'kill-switch']) }),
    result: z.strictObject({ stopped: z.int().min(0) }),
    timeoutMs: 1_000,
  },
} as const;

export const COMPUTER_TO_MAIN_CALLS = {
  /** L23 §5.3: the screens as they are now. */
  'computer.displays': {
    params: NoParams,
    result: z.strictObject({ displays: z.array(DisplaySchema).max(32) }),
    timeoutMs: TIMEOUT_MS,
  },
  /** One picture of a screen in BGRA, top row first. */
  'computer.capture': {
    params: z.strictObject({
      displayId: DisplayId,
      size: z.strictObject({ widthPx: Pixels, heightPx: Pixels }),
    }),
    result: z.strictObject({ bitmap: Bitmap, widthPx: Pixels, heightPx: Pixels }),
    timeoutMs: 1_000,
  },
  /** Starts the driver, or keeps the one that runs. Its port comes with `computerDriver.port`. */
  'computer.startDriver': {
    params: NoParams,
    result: z.strictObject({ driverEpoch: z.int().positive() }),
    timeoutMs: TIMEOUT_MS,
  },
  'computer.indicator.show': {
    params: z.strictObject({
      sessionId: ComputerSessionId,
      displayId: DisplayId,
      ...IndicatorText,
    }),
    result: Ok,
    timeoutMs: TIMEOUT_MS,
  },
  'computer.indicator.update': {
    params: z.strictObject({ sessionId: ComputerSessionId, ...IndicatorText }),
    result: Ok,
    timeoutMs: TIMEOUT_MS,
  },
  'computer.indicator.hide': {
    params: z.strictObject({ sessionId: ComputerSessionId }),
    result: Ok,
    timeoutMs: TIMEOUT_MS,
  },
  /** The browsers main may kill. `pgid` is null on Windows. */
  'computer.browserProcess': {
    params: z.strictObject({
      pid: z.int().positive(),
      pgid: z.int().positive().nullable(),
      running: z.boolean(),
    }),
    result: Ok,
    timeoutMs: TIMEOUT_MS,
  },
  /** R54: the approvals of a desktop session in a panel that takes no focus. */
  'computer.approvalPanel.show': {
    params: z.strictObject({
      sessionId: ComputerSessionId,
      displayId: DisplayId,
      approvalIds: ApprovalIds.min(1),
    }),
    result: Ok,
    timeoutMs: TIMEOUT_MS,
  },
  /** An empty list hides the panel. */
  'computer.approvalPanel.update': {
    params: z.strictObject({ approvalIds: ApprovalIds }),
    result: Ok,
    timeoutMs: TIMEOUT_MS,
  },
  'computer.approvalPanel.hide': {
    params: z.strictObject({ sessionId: ComputerSessionId }),
    result: Ok,
    timeoutMs: TIMEOUT_MS,
  },
  'computer.selfTest': {
    params: z.strictObject({ kind: z.enum(['capture', 'input']) }),
    result: z.strictObject({
      ok: z.boolean(),
      reason: z.enum(['blank_frame', 'input_dropped', 'driver_unavailable']).optional(),
    }),
    timeoutMs: TIMEOUT_MS,
  },
  /** Whether the driver injected a button event within 100 ms of `at` (epoch ms). */
  'computer.wasInjected': {
    params: z.strictObject({ at: z.number().min(0) }),
    result: z.strictObject({ injected: z.boolean() }),
    timeoutMs: 2_000,
  },
  'computer.permissions': {
    params: NoParams,
    result: z.strictObject({ screen: PermissionFlag, accessibility: PermissionFlag }),
    timeoutMs: TIMEOUT_MS,
  },
  /** Asks the system once, then opens its settings. */
  'computer.requestPermission': {
    params: z.strictObject({ kind: Permission }),
    result: z.strictObject({ openedSettings: z.boolean(), relaunchRequired: z.boolean() }),
    timeoutMs: TIMEOUT_MS,
  },
} as const;

/** Notifications of main. */
export const COMPUTER_MESSAGES = [
  /** L23 §5.4: the port of the driver that `computer.startDriver` started. */
  z.strictObject({ type: z.literal('computerDriver.port'), driverEpoch: z.int().positive() }),
  /** L23 §5.3: a screen came, left or changed its size. A desktop session pauses. */
  z.strictObject({ type: z.literal('computer.displaysChanged') }),
] as const;
