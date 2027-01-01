import { describe, expect, expectTypeOf, it } from 'vitest';
import type * as views from '../views';
import { COMPUTER_MESSAGES, COMPUTER_TO_MAIN_CALLS } from '../computer-bridge';
import {
  DriverNoticeSchema,
  DriverReplySchema,
  DriverRequestSchema,
  MainToDriverSchema,
  TYPE_CHUNK,
} from '../computer-driver';
import { computerMeta } from '../computer-meta';
import {
  BrowserProfileViewSchema,
  ComputerFrameSchema,
  ComputerSessionViewSchema,
  ComputerStatusSchema,
  TakeoverFrameSchema,
  type BrowserProfileView,
  type ComputerSessionView,
} from '../entities/computer';
import { COMPUTER_EVENT_PAYLOADS } from '../entities/computer-events';
import { MessageBlockSchema } from '../entities/message-blocks';
import { SESSION_EVENT_TYPES } from '../entities/session-events';
import { ERROR_CATALOGUE } from '../errors';
import { M9_ERROR_CATALOGUE } from '../errors-m9';
import { M9_EVENT_CATALOGUE } from '../events-m9';
import { MainToCoreMessageSchema } from '../host-bridge';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import { browserContract, computerContract } from './computer';

const ULID = '01JF0000000000000000000000';
const id = `cus_${ULID}`;
const run = `run_${ULID}`;
const at = '2026-12-30T12:00:00.000Z';
const session = {
  id,
  kind: 'browser',
  state: 'active',
  agentId: `agt_${ULID}`,
  runId: run,
  conversationId: `cnv_${ULID}`,
  profileId: `bpr_${ULID}`,
  askEveryAction: false,
  actionCount: 3,
  startedAt: at,
};
const all: Record<string, ProcedureMeta> = computerMeta;
const meta = (path: string) => {
  const found = all[path];
  if (!found) throw new TypeError(`${path} has no metadata`);
  return resolveMeta(found);
};
const input = (procedure: unknown, value: unknown) =>
  (procedure as { '~orpc': { inputSchema: { safeParse(v: unknown): { success: boolean } } } })[
    '~orpc'
  ].inputSchema.safeParse(value).success;

/** An optional field without its `undefined`, as `provider.test.ts` compares views. */
type Defined<T> = T extends object ? { [K in keyof T]: Defined<Exclude<T[K], undefined>> } : T;

describe('the M9 contract (contract 0.10)', () => {
  it('L23 §3.1: a device may watch and stop, and only this computer may act on the page', () => {
    const access = Object.fromEntries(
      Object.keys(computerMeta).map((path) => [path, meta(path).access]),
    );
    const remote = Object.keys(access).filter((path) => access[path] !== 'local-only');
    expect(remote.sort()).toEqual([
      'browser.profiles.list',
      'computer.live',
      'computer.sessions.frames',
      'computer.sessions.list',
      'computer.status',
      'computer.stop',
      'computer.takeover.done',
    ]);
    expect(all['computer.live']).toMatchObject({ scope: 'observe', kind: 'stream' });
    expect(all['computer.sessions.frames']).toMatchObject({ scope: 'observe' });
    expect(all['computer.stop']).toMatchObject({
      scope: 'chat',
      allowedWhileDraining: true,
      allowedAtCriticalDisk: true,
    });
  });

  it('L23 §5.8: what shows or writes the page is never logged', () => {
    for (const path of [
      'computer.live',
      'computer.sessions.frames',
      'computer.takeover.view',
      'computer.takeover.input',
    ])
      expect(meta(path).sensitive, path).toBe(true);
  });

  it('carries a session, a profile and the status', () => {
    expect(ComputerSessionViewSchema.parse(session)).toEqual(session);
    expect(ComputerSessionViewSchema.safeParse({ ...session, state: 'idle' }).success).toBe(false);
    const profile = {
      id: `bpr_${ULID}`,
      kind: 'named',
      name: 'Work',
      engine: 'chrome',
      sizeBytes: 0,
      missing: false,
      inUse: false,
    };
    expect(BrowserProfileViewSchema.parse(profile)).toEqual(profile);
    expect(BrowserProfileViewSchema.safeParse({ ...profile, name: ' ' }).success).toBe(false);
    expect(BrowserProfileViewSchema.safeParse({ ...profile, dir: '/x' }).success).toBe(false);
    const status = {
      browser: {
        enabled: true,
        engine: 'playwright-chromium',
        engineInstalled: false,
        installable: true,
        installing: { pct: 42 },
        channels: ['chrome'],
      },
      desktop: {
        enabled: false,
        experimental: true,
        platformSupport: 'wayland-no-portal',
        permissions: { screen: 'stale', accessibility: 'granted' },
        hotkeyRegistered: false,
        needsRelaunch: false,
      },
      live: [session],
    };
    expect(ComputerStatusSchema.parse(status)).toEqual(status);
    const action = { n: 1, at, class: 'pointer', action: 'click', result: 'ok', frame: null };
    // No longer kept, or never there: a client can tell one from the other.
    for (const hadPicture of [true, false])
      expect(ComputerFrameSchema.parse({ ...action, hadPicture })).toEqual({
        ...action,
        hadPicture,
      });
    expect(ComputerFrameSchema.safeParse(action).success).toBe(false);
    expectTypeOf<
      Defined<ComputerSessionView> extends views.ComputerSessionView ? true : false
    >().toEqualTypeOf<true>();
    expectTypeOf<
      Defined<BrowserProfileView> extends views.BrowserProfileView ? true : false
    >().toEqualTypeOf<true>();
  });

  it('takes mouse, wheel, key and text of a take-over and nothing else', () => {
    const send = (event: object) =>
      input(computerContract.takeover.input, {
        computerSessionId: id,
        inputId: 'input-0001',
        event,
      });
    const point = { x: 10, y: 20, modifiers: [] };
    expect(send({ kind: 'mouse', type: 'down', ...point, button: 'left', clickCount: 1 })).toBe(
      true,
    );
    expect(send({ kind: 'wheel', ...point, deltaX: 0, deltaY: 120 })).toBe(true);
    expect(send({ kind: 'key', type: 'down', key: 'a', code: 'KeyA', modifiers: [] })).toBe(true);
    expect(send({ kind: 'text', text: 'olá' })).toBe(true);
    expect(send({ kind: 'text', text: 'x'.repeat(2_001) })).toBe(false);
    expect(send({ kind: 'mouse', type: 'down', x: -1, y: 0, button: 'left' })).toBe(false);
    expect(send({ kind: 'script', code: 'alert(1)' })).toBe(false);
    expect(send({ kind: 'dialog', id: '1', accept: true, text: '' })).toBe(true);
    expect(send({ kind: 'dialog', id: '1' })).toBe(false);
    expect(send({ kind: 'dialog', id: '1', accept: true, text: 'x'.repeat(2_001) })).toBe(false);
  });

  it('R5225: a picture of a take-over can carry what the page asks', () => {
    const picture = { jpeg: null, at: '2026-08-01T10:00:00.000Z', widthPx: 1_280, heightPx: 800 };
    const ok = (more: object) => TakeoverFrameSchema.safeParse({ ...picture, ...more }).success;
    expect(ok({})).toBe(true);
    expect(ok({ dialog: { id: '1', kind: 'prompt', text: 'Name?', defaultText: '' } })).toBe(true);
    expect(ok({ dialog: { id: '1', kind: 'select', text: 'Name?' } })).toBe(false);
    expect(ok({ fileRefused: true })).toBe(true);
  });

  it('names a profile by its id and never by a path', () => {
    const { profiles } = browserContract;
    expect(input(profiles.create, { name: ' Work ' })).toBe(true);
    expect(input(profiles.create, { name: 'x'.repeat(61) })).toBe(false);
    expect(input(profiles.clearData, { id: `bpr_${ULID}` })).toBe(true);
    expect(input(profiles.clearData, { id: '../x' })).toBe(false);
  });

  it('L23 §9: the block of a session, the 28th', () => {
    const block = {
      type: 'computer',
      computerSessionId: id,
      kind: 'browser',
      state: 'taken_over',
      agentId: session.agentId,
      takeover: { reasonKey: 'computer.takeover.captcha', requestedAt: at, expiresAt: at },
    };
    expect(MessageBlockSchema.parse(block)).toEqual(block);
    expect(MessageBlockSchema.safeParse({ ...block, takeover: { url: 'x' } }).success).toBe(false);
  });

  it('L23 §2.3: seven events of the session log replace the placeholder', () => {
    expect(Object.keys(COMPUTER_EVENT_PAYLOADS)).toHaveLength(7);
    expect(SESSION_EVENT_TYPES).not.toContain('computer.event');
    const action = {
      computerSessionId: id,
      n: 1,
      class: 'credential',
      action: 'fill',
      params: { ref: 'e3', credentialId: `sec_${ULID}`, field: 'password' },
      result: 'ok',
      durationMs: 12,
    };
    expect(COMPUTER_EVENT_PAYLOADS['computer.action'].parse(action)).toEqual(action);
    expect(
      COMPUTER_EVENT_PAYLOADS['computer.ended'].safeParse({ computerSessionId: id, reason: 'x' })
        .success,
    ).toBe(false);
  });

  it('adds 33 errors and 7 events, and keeps the approval error of M3', () => {
    expect(Object.keys(M9_ERROR_CATALOGUE)).toHaveLength(34);
    expect(Object.keys(M9_EVENT_CATALOGUE)).toHaveLength(7);
    expect(ERROR_CATALOGUE).toHaveProperty(['approval.injected_input']);
    expect(
      M9_EVENT_CATALOGUE['computer.permission_missing'].payload.safeParse({
        permission: 'screen',
        state: 'stale',
      }).success,
    ).toBe(true);
  });
});

describe('messages of main and of the driver (L23 §5.4, §5.7)', () => {
  it('asks main for a picture, a driver, the indicator and the panel', () => {
    const accepts = (method: keyof typeof COMPUTER_TO_MAIN_CALLS, params: object) =>
      COMPUTER_TO_MAIN_CALLS[method].params.safeParse(params).success;
    const size = { widthPx: 2880, heightPx: 1800 };
    expect(accepts('computer.capture', { displayId: '1', size })).toBe(true);
    expect(accepts('computer.capture', { displayId: '1', size: { ...size, widthPx: 0 } })).toBe(
      false,
    );
    const panel = { sessionId: id, displayId: '1', approvalIds: [`apr_${ULID}`] };
    expect(accepts('computer.approvalPanel.show', panel)).toBe(true);
    expect(accepts('computer.approvalPanel.show', { ...panel, approvalIds: [] })).toBe(false);
    expect(accepts('computer.approvalPanel.update', { approvalIds: [] })).toBe(true);
    expect(accepts('computer.browserProcess', { pid: 10, pgid: null, running: true })).toBe(true);
    expect(
      COMPUTER_TO_MAIN_CALLS['computer.capture'].result.safeParse({
        bitmap: new Uint8Array(4),
        widthPx: 1,
        heightPx: 1,
      }).success,
    ).toBe(true);
  });

  it('hears a stop, the port of the driver and a change of screens', () => {
    const hears = (message: object) => MainToCoreMessageSchema.safeParse(message).success;
    const stop = { type: 'call', id: 1, method: 'computer.stopped', params: { by: 'hotkey' } };
    expect(hears(stop)).toBe(true);
    expect(hears({ ...stop, params: { by: 'agent' } })).toBe(false);
    expect(hears({ type: 'computerDriver.port', driverEpoch: 1 })).toBe(true);
    expect(hears({ type: 'computerDriver.port', driverEpoch: 0 })).toBe(false);
    expect(hears({ type: 'computer.displaysChanged' })).toBe(true);
    expect(COMPUTER_MESSAGES).toHaveLength(2);
  });

  it('L23 §5.4: bounds one request of typing', () => {
    const type = (text: string) =>
      DriverRequestSchema.safeParse({ id: 1, op: 'type', text, delayMs: 8 }).success;
    expect(type('x'.repeat(TYPE_CHUNK))).toBe(true);
    // Fifty characters can take two code units each.
    expect(type('😀'.repeat(TYPE_CHUNK))).toBe(true);
    expect(type('x'.repeat(TYPE_CHUNK * 2 + 1))).toBe(false);
    // A notice is no answer, and has nothing in it that could carry a text.
    expect(DriverNoticeSchema.safeParse({ type: 'closed' }).success).toBe(true);
    expect(DriverNoticeSchema.safeParse({ type: 'closed', text: 'x' }).success).toBe(false);
    expect(DriverReplySchema.safeParse({ type: 'closed' }).success).toBe(false);
    expect(DriverRequestSchema.safeParse({ id: 1, op: 'exec', command: 'x' }).success).toBe(false);
  });

  it('tells the driver where the windows of Koda are, or that nobody knows', () => {
    const windows = { type: 'computer.windows', focused: false };
    expect(MainToDriverSchema.safeParse({ ...windows, bounds: null }).success).toBe(true);
    expect(
      MainToDriverSchema.safeParse({
        ...windows,
        bounds: [{ x: 0, y: 0, width: 360, height: 40 }],
      }).success,
    ).toBe(true);
    expect(MainToDriverSchema.safeParse({ ...windows, bounds: [{ x: 0 }] }).success).toBe(false);
  });
});
