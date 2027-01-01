import { describe, expect, it } from 'vitest';
import { KodaError } from './errors';
import {
  BRIDGE_TIMEOUT_MS,
  CORE_TO_MAIN_CALLS,
  CoreToMainMessageSchema,
  CoreToMainSchema,
  MAIN_TO_CORE_CALLS,
  MainToCoreMessageSchema,
  bridgeTimeoutMs,
  isActive,
  parseBridgeResult,
} from './host-bridge';

const activity = {
  runningRuns: 0,
  waitingRuns: 0,
  queuedRuns: 0,
  heldRuns: 0,
  activeTerminals: 0,
  activeComputerUse: false,
  keepAwake: false,
};

describe('HostBridge protocol (L01 §3.6)', () => {
  it('accepts a PTY port generation only from main and with a positive epoch', () => {
    const port = { type: 'ptyHost.port', ptyEpoch: 1 };
    expect(MainToCoreMessageSchema.safeParse(port).success).toBe(true);
    expect(CoreToMainMessageSchema.safeParse(port).success).toBe(false);
    expect(MainToCoreMessageSchema.safeParse({ ...port, argv: ['sh'] }).success).toBe(false);
    for (const ptyEpoch of [0, -1, 1.5, '1']) {
      expect(MainToCoreMessageSchema.safeParse({ ...port, ptyEpoch }).success).toBe(false);
    }
  });
  it('keeps the M0 messages valid', () => {
    const attach = {
      type: 'attachClient',
      clientId: 'c1',
      windowId: 1,
      principal: 'local-desktop',
    };
    expect(MainToCoreMessageSchema.safeParse(attach).success).toBe(true);
    expect(
      MainToCoreMessageSchema.safeParse({ type: 'detachClient', clientId: 'c1' }).success,
    ).toBe(true);
    const ready = { type: 'ready', coreEpoch: 2, bootMs: 120, safeMode: false };
    expect(CoreToMainMessageSchema.safeParse(ready).success).toBe(true);
    expect(CoreToMainSchema.safeParse(ready).success).toBe(true);
    const fatal = { type: 'fatal', error: new KodaError('core.datadir_locked').toJSON() };
    expect(CoreToMainMessageSchema.safeParse(fatal).success).toBe(true);
  });

  it('L01 §3.6: the system client has no window, and a client of the desktop can do without one', () => {
    const base = { type: 'attachClient', clientId: 'main-internal' };
    expect(
      MainToCoreMessageSchema.safeParse({ ...base, windowId: null, principal: 'system' }).success,
    ).toBe(true);
    expect(
      MainToCoreMessageSchema.safeParse({ ...base, windowId: 3, principal: 'system' }).success,
    ).toBe(false);
    expect(
      MainToCoreMessageSchema.safeParse({ ...base, windowId: null, principal: 'local-desktop' })
        .success,
    ).toBe(true);
    expect(
      MainToCoreMessageSchema.safeParse({ ...base, windowId: 1, principal: 'device:dev_x' })
        .success,
    ).toBe(false);
  });

  it('carries calls with correlation ids and per-method params', () => {
    const ping = { type: 'call', id: 7, method: 'ping', params: {} };
    expect(MainToCoreMessageSchema.safeParse(ping).success).toBe(true);
    expect(MainToCoreMessageSchema.safeParse({ ...ping, id: 0 }).success).toBe(false);
    const open = {
      type: 'call',
      id: 1,
      method: 'os.openExternal',
      params: { url: 'https://example.com', source: 'link' },
    };
    expect(CoreToMainMessageSchema.safeParse(open).success).toBe(true);
    expect(
      CoreToMainMessageSchema.safeParse({ ...open, params: { url: 'https://example.com' } })
        .success,
    ).toBe(false);
    expect(
      CoreToMainMessageSchema.safeParse({ type: 'call', id: 2, method: 'os.nope', params: {} })
        .success,
    ).toBe(false);
    expect(
      CoreToMainMessageSchema.safeParse({
        type: 'call',
        id: 3,
        method: 'vault.wrap',
        params: { key: 'not base64!' },
      }).success,
    ).toBe(false);
  });

  it('answers calls with a reply holding a result or a KodaError', () => {
    const pong = { type: 'reply', id: 7, ok: true, result: { state: 'ready', eventLoopLagMs: 3 } };
    expect(CoreToMainMessageSchema.safeParse(pong).success).toBe(true);
    expect(parseBridgeResult('main-to-core', 'ping', pong.result).success).toBe(true);
    expect(parseBridgeResult('main-to-core', 'ping', { state: 'asleep' }).success).toBe(false);
    const refused = {
      type: 'reply',
      id: 1,
      ok: false,
      error: new KodaError('net.blocked_scheme').toJSON(),
    };
    expect(MainToCoreMessageSchema.safeParse(refused).success).toBe(true);
    expect(parseBridgeResult('core-to-main', 'os.confirm', { confirmed: true }).success).toBe(true);
    expect(parseBridgeResult('core-to-main', 'legacy.readUiSettings', null).success).toBe(true);
    expect(parseBridgeResult('core-to-main', 'os.pickFolder', { path: null }).success).toBe(true);
  });

  it('sends boot.progress and activity notifications', () => {
    expect(
      CoreToMainMessageSchema.safeParse({ type: 'boot.progress', phase: 'migrate', step: 1, of: 3 })
        .success,
    ).toBe(true);
    expect(CoreToMainMessageSchema.safeParse({ type: 'activity', activity }).success).toBe(true);
    expect(isActive(activity)).toBe(false);
    expect(isActive({ ...activity, activeTerminals: 1 })).toBe(true);
    expect(isActive({ ...activity, waitingRuns: 4, queuedRuns: 2 })).toBe(false);
  });

  it('binds drop grants to an attached client and rejects paths in place of tokens', () => {
    const grant = { type: 'call', id: 1, method: 'paths.grant' };
    const accepts = (params: unknown) =>
      MainToCoreMessageSchema.safeParse({ ...grant, params }).success;
    expect(accepts({ paths: ['/a'] })).toBe(false);
    expect(accepts({ paths: ['../a'], clientId: 'c1' })).toBe(false);
    expect(accepts({ paths: ['/a', 'C:/b'], clientId: 'c1' })).toBe(true);
    const file = { dev: 12, ino: 8, size: 94, mtimeMs: 10.25 };
    const drop = { paths: ['/a'], clientId: 'c1', identities: [file] };
    expect(accepts(drop)).toBe(true);
    const exact = {
      dev: '1234',
      ino: '18446744073709551613',
      size: 5,
      mtimeNs: '1780010023999112123',
    };
    expect(accepts({ ...drop, identities: [exact] })).toBe(true);
    expect(accepts({ ...drop, identities: [{ ...exact, ino: '1.99' }] })).toBe(false);
    expect(accepts({ ...drop, identities: [{ ...file, ino: 2 ** 54 }] })).toBe(false);
    expect(accepts({ ...drop, identities: [file, file] })).toBe(false);
    expect(accepts({ ...drop, identities: [{ ...file, size: -1 }] })).toBe(false);
    expect(parseBridgeResult('main-to-core', 'paths.grant', { tokens: ['/a'] }).success).toBe(
      false,
    );
    for (const method of ['os.openPath', 'os.trashItem']) {
      const valid = (path: string) =>
        CoreToMainMessageSchema.safeParse({ type: 'call', id: 1, method, params: { path } })
          .success;
      expect(valid('C:/notes.txt')).toBe(true);
      expect(valid('../notes.txt')).toBe(false);
    }
  });

  it('binds frame navigation to the private window client and classifies the returned CSP', () => {
    const token = 'a'.repeat(32);
    const accepts = (method: string, params: unknown) =>
      MainToCoreMessageSchema.safeParse({ type: 'call', id: 1, method, params }).success;
    expect(accepts('frames.resolve', { id: token, clientId: 'c1' })).toBe(true);
    for (const action of ['mount', 'touch', 'unmount'])
      expect(accepts('frames.resolve', { id: token, clientId: 'c1', action })).toBe(true);
    expect(accepts('frames.resolve', { id: token, clientId: 'c1', action: 'extend' })).toBe(false);
    const load = { token, path: '/index.html', entry: true, clientId: 'c1' };
    expect(accepts('artifacts.resolveFrame', load)).toBe(true);
    expect(accepts('artifacts.resolveFrame', { ...load, entry: 1 })).toBe(false);
    const resolves = (kind: string) =>
      parseBridgeResult('main-to-core', 'frames.resolve', {
        data: 'YQ==',
        connectDomains: [],
        kind,
      }).success;
    expect(resolves('artifact')).toBe(true);
    expect(resolves('mcp-app')).toBe(true);
    expect(resolves('unknown')).toBe(false);
  });

  it('keeps blob paths private and bounds frame reads', () => {
    const blob = { path: '/private/blobs/b', mime: 'text/plain', size: 5 };
    expect(parseBridgeResult('main-to-core', 'blobs.resolve', blob).success).toBe(true);
    expect(
      parseBridgeResult('main-to-core', 'blobs.resolve', { ...blob, mime: 'text/plain\n' }).success,
    ).toBe(false);
    expect(
      parseBridgeResult('main-to-core', 'frames.resolve', { data: 'YQ==', connectDomains: [] })
        .success,
    ).toBe(true);
    const read = (data: string) =>
      parseBridgeResult('main-to-core', 'artifacts.resolveFrame', {
        mime: 'text/html',
        data,
        size: 310000,
      }).success;
    expect(read('YQ==')).toBe(true);
    expect(read('A'.repeat(400000))).toBe(false);
    expect(parseBridgeResult('main-to-core', 'artifacts.resolveFrame', blob).success).toBe(false);
  });

  it('times calls out after 10 s, except dialogs', () => {
    expect(bridgeTimeoutMs('core-to-main', 'vault.unwrap')).toBe(BRIDGE_TIMEOUT_MS);
    expect(bridgeTimeoutMs('core-to-main', 'os.confirm')).toBeNull();
    expect(bridgeTimeoutMs('core-to-main', 'os.pickSave')).toBeNull();
    expect(bridgeTimeoutMs('main-to-core', 'ping')).toBe(5_000);
  });

  it('carries what M7 shows and hears, and keeps routes inside the app', () => {
    const call = (method: string, params: object) =>
      CoreToMainMessageSchema.safeParse({ type: 'call', id: 1, method, params }).success;
    const show = { id: 'inb_1', titleKey: 'notify.finished', href: '/inbox', silent: true };
    expect(call('notify.show', { ...show, titleParams: { count: 2 }, bodyText: 'Done' })).toBe(
      true,
    );
    expect(call('notify.show', { ...show, href: 'https://example.com' })).toBe(false);
    expect(call('notify.show', { ...show, bodyText: 'x'.repeat(141) })).toBe(false);
    expect(call('notify.withdraw', { id: 'inb_1' })).toBe(true);
    expect(call('os.idleTime', {})).toBe(true);
    expect(call('os.setBadge', { count: 0 })).toBe(true);
    expect(call('os.setBadge', { count: -1 })).toBe(false);
    expect(call('power.scheduleWake', { at: '2026-12-29T08:58:00.000Z' })).toBe(true);
    expect(call('power.scheduleWake', { at: 'tomorrow' })).toBe(false);
    expect(call('power.cancelWake', {})).toBe(true);

    const hears = (message: object) => MainToCoreMessageSchema.safeParse(message).success;
    const presence = {
      type: 'presence',
      windowId: 'main',
      focused: true,
      visibleRoute: '/inbox',
      lastInputAt: '2026-12-29T08:58:00.000Z',
    };
    expect(hears(presence)).toBe(true);
    expect(hears({ ...presence, visibleRoute: null })).toBe(true);
    expect(hears({ ...presence, focused: 'yes' })).toBe(false);
    expect(hears({ type: 'notify.clicked', id: 'inb_1' })).toBe(true);
    expect(hears({ type: 'notify.clicked' })).toBe(false);
  });

  it('knows every call of the tables as a message', () => {
    const isKnown = (schema: typeof CoreToMainMessageSchema | typeof MainToCoreMessageSchema) => {
      return (method: string) => {
        const { error } = schema.safeParse({ type: 'call', id: 1, method, params: {} });
        return !error?.issues.some(({ path }) => path.join('.') === 'method');
      };
    };
    expect(isKnown(CoreToMainMessageSchema)('update.other')).toBe(false);
    for (const method of Object.keys(CORE_TO_MAIN_CALLS))
      expect(isKnown(CoreToMainMessageSchema)(method), method).toBe(true);
    for (const method of Object.keys(MAIN_TO_CORE_CALLS))
      expect(isKnown(MainToCoreMessageSchema)(method), method).toBe(true);
  });

  it('carries the updater of M11', () => {
    const call = (method: string, params: object) =>
      CoreToMainMessageSchema.safeParse({ type: 'call', id: 1, method, params }).success;
    expect(call('update.check', { installAnyway: false })).toBe(true);
    expect(call('update.check', {})).toBe(false);
    expect(call('update.install', { force: true })).toBe(true);
    expect(call('update.goBack', { version: '1.4.0' })).toBe(true);
    expect(call('update.goBack', { version: '../1.4.0' })).toBe(false);
    expect(bridgeTimeoutMs('core-to-main', 'update.goBack')).toBeNull();

    const hears = (update: object) =>
      MainToCoreMessageSchema.safeParse({ type: 'update.state', update }).success;
    expect(hears({ state: 'off', reason: 'dev-build' })).toBe(true);
    expect(hears({ state: 'ready', mode: 'install', version: '1.5.0' })).toBe(true);
    expect(hears({ state: 'ready', mode: 'notify', version: '1.5.0' })).toBe(false);
  });
});
