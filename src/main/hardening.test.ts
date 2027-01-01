import type { Session, WebContents } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({
  webRequest: { onBeforeRequest: vi.fn<Session['webRequest']['onBeforeRequest']>() },
  setPermissionRequestHandler: vi.fn<Session['setPermissionRequestHandler']>(),
  setPermissionCheckHandler: vi.fn<Session['setPermissionCheckHandler']>(),
  setDevicePermissionHandler: vi.fn<Session['setDevicePermissionHandler']>(),
  setDisplayMediaRequestHandler: vi.fn<Session['setDisplayMediaRequestHandler']>(),
}));
vi.mock('electron', () => ({
  app: { on: vi.fn() },
  net: {},
  protocol: {},
  session: { defaultSession: ui },
}));

const { hardenSessions } = await import('./hardening');
const origin = 'app://koda';
const page = origin + '/index.html#/chat';
const main = { isMainFrame: true, requestingUrl: page, securityOrigin: origin };
const contents = { getURL: () => page } as WebContents;

type Request = NonNullable<Parameters<Session['setPermissionRequestHandler']>[0]>;
type Check = NonNullable<Parameters<Session['setPermissionCheckHandler']>[0]>;

function request(permission: Parameters<Request>[1], details: Parameters<Request>[3]) {
  const handler = ui.setPermissionRequestHandler.mock.lastCall?.[0];
  const callback = vi.fn();
  handler?.(contents, permission, callback, details);
  expect(callback).toHaveBeenCalledTimes(1);
  return callback.mock.calls[0]?.[0];
}

function check(permission: Parameters<Check>[1], details: Parameters<Check>[3], url = origin) {
  const handler = ui.setPermissionCheckHandler.mock.lastCall?.[0];
  return handler?.(contents, permission, url, details);
}

beforeEach(() => {
  vi.clearAllMocks();
  hardenSessions();
});

describe('L03 §5.8: outbound requests from the renderer session', () => {
  function cancelled(
    url: string,
    resourceType: Electron.OnBeforeRequestListenerDetails['resourceType'] = 'image',
  ) {
    const handler = ui.webRequest.onBeforeRequest.mock.lastCall?.[0];
    const reply = vi.fn();
    handler?.({ url, resourceType } as Electron.OnBeforeRequestListenerDetails, reply);
    expect(reply).toHaveBeenCalledOnce();
    return reply.mock.calls[0]?.[0].cancel;
  }

  it('L03 AC 55: fails closed when Electron detaches a child before the request handler runs', () => {
    const handler = ui.webRequest.onBeforeRequest.mock.lastCall?.[0];
    const reply = vi.fn();
    const detached = {
      url: 'koda-blob://object/',
      resourceType: 'image',
      get frame() {
        throw new Error('Frame disposed');
      },
    };
    const lost = {
      url: 'koda-img://proxy/a',
      resourceType: 'image',
      frame: null,
      initiatorOrigin: 'null',
    };
    const lostReply = vi.fn();
    handler?.(lost as Electron.OnBeforeRequestListenerDetails, lostReply);
    expect(lostReply).toHaveBeenCalledExactlyOnceWith({ cancel: true });
    handler?.(detached as unknown as Electron.OnBeforeRequestListenerDetails, reply);
    expect(reply).toHaveBeenCalledExactlyOnceWith({ cancel: true });
  });

  it('permits the packaged protocols while denying direct file, network and socket requests', () => {
    for (const target of [
      page,
      'koda-img://proxy/a',
      'koda-blob://object/a',
      'data:image/png,1',
      'blob:app://koda/one',
      'devtools://devtools/',
    ]) {
      expect(cancelled(target), target).toBe(false);
    }
    for (const target of [
      'https://example.com/x.png',
      'file:///fixture',
      'koda-frame://one/',
      'koda-artifact://one/',
      'http://localhost:5173',
      'ws://localhost:5173/',
      'https://localhost/',
      'not-a-url',
    ]) {
      expect(cancelled(target), target).toBe(true);
    }
  });

  it('L03 AC 55: refuses dropped frame ownership and unregistered children even on allowed app schemes', () => {
    for (const url of [
      'app://koda/index.html',
      'koda-frame://' + 'a'.repeat(32) + '/',
      'koda-artifact://' + 'a'.repeat(32) + '/index.html',
    ]) {
      expect(cancelled(url, 'subFrame')).toBe(true);
    }
  });

  it('allows only the configured dev origin and its HMR socket', () => {
    hardenSessions('http://localhost:5173/app');
    expect(cancelled('http://localhost:5173/script.js', 'script')).toBe(false);
    expect(cancelled('ws://localhost:5173/', 'webSocket')).toBe(false);
    expect(cancelled('http://localhost:51730/')).toBe(true);
    expect(cancelled('http://localhost:5173@other.example/')).toBe(true);
    expect(cancelled('http://127.0.0.1:5173/')).toBe(true);
    expect(cancelled('ws://localhost:5174/', 'webSocket')).toBe(true);
    expect(cancelled('https://localhost:5173/')).toBe(true);
    hardenSessions('https://localhost:4173/');
    expect(cancelled('wss://localhost:4173/', 'webSocket')).toBe(false);
    expect(cancelled('ws://localhost:4173/', 'webSocket')).toBe(true);
  });
});

describe('L03 AC 19: permissions installed on the renderer session', () => {
  it('grants the app a sanitized clipboard write and microphone-only voice input', () => {
    expect(request('clipboard-sanitized-write', main)).toBe(true);
    expect(check('clipboard-sanitized-write', main)).toBe(true);
    expect(request('media', { ...main, mediaTypes: ['audio'] })).toBe(true);
    expect(check('media', { ...main, mediaType: 'audio' }, origin + '/')).toBe(true);
  });

  it('keeps clipboard writes on the trusted renderer, with no microphone in the dev server', () => {
    const frame = { ...main, isMainFrame: false };
    expect(request('clipboard-sanitized-write', frame)).toBe(false);
    expect(check('clipboard-sanitized-write', frame)).toBe(false);
    const devOrigin = 'http://localhost:5173';
    const dev = { ...main, securityOrigin: devOrigin, requestingUrl: devOrigin + '/index.html' };
    expect(request('clipboard-sanitized-write', dev)).toBe(false);
    hardenSessions(devOrigin);
    expect(request('clipboard-sanitized-write', dev)).toBe(true);
    expect(check('clipboard-sanitized-write', dev, devOrigin)).toBe(true);
    expect(request('media', { ...dev, mediaTypes: ['audio'] })).toBe(false);
    expect(check('media', { ...dev, mediaType: 'audio' }, devOrigin)).toBe(false);
  });

  it('refuses mixed capture, missing metadata, cameras and non-audio checks', () => {
    expect(request('media', main)).toBe(false);
    expect(request('media', { ...main, mediaTypes: [] })).toBe(false);
    expect(request('media', { ...main, mediaTypes: ['audio', 'video'] })).toBe(false);
    expect(request('media', { ...main, mediaTypes: ['video'] })).toBe(false);
    expect(check('media', main)).toBe(false);
    expect(check('media', { ...main, mediaType: 'video' })).toBe(false);
    expect(check('media', { ...main, mediaType: 'unknown' })).toBe(false);
  });

  it('requires a top-level app document and consistent origins', () => {
    for (const details of [
      { ...main, isMainFrame: false },
      { ...main, requestingUrl: 'koda-frame://fixture/' },
      { ...main, requestingUrl: 'app://koda.example/index.html' },
      { ...main, requestingUrl: 'app://koda@other/index.html' },
      { ...main, requestingUrl: 'app://koda:8000/index.html' },
      { ...main, requestingUrl: 'http://localhost:5173' },
      { ...main, requestingUrl: 'malformed' },
      { ...main, securityOrigin: 'https://other.example' },
    ]) {
      expect(request('media', { ...details, mediaTypes: ['audio'] })).toBe(false);
      expect(check('media', { ...details, mediaType: 'audio' })).toBe(false);
    }
    expect(check('media', { ...main, mediaType: 'audio' }, 'https://other.example')).toBe(false);
    expect(check('media', { ...main, mediaType: 'audio', embeddingOrigin: origin })).toBe(true);
    expect(
      check('media', { ...main, mediaType: 'audio', embeddingOrigin: 'https://other.example' }),
    ).toBe(false);
    const handler = ui.setPermissionCheckHandler.mock.lastCall?.[0];
    expect(handler?.(null, 'media', origin, { ...main, mediaType: 'audio' })).toBe(false);
  });

  it('denies Chromium fullscreen, screen sharing, clipboard reads and unrelated permissions', () => {
    for (const permission of [
      'fullscreen',
      'automatic-fullscreen',
      'clipboard-read',
      'notifications',
      'geolocation',
      'display-capture',
      'usb',
      'serial',
      'unknown',
    ] as const) {
      expect(request(permission, { ...main, mediaTypes: ['audio'] }), permission).toBe(false);
      expect(check(permission, { ...main, mediaType: 'audio' }), permission).toBe(false);
    }
  });

  it('also denies device grants and the separate display-capture callback', () => {
    const device = ui.setDevicePermissionHandler.mock.lastCall?.[0];
    const display = ui.setDisplayMediaRequestHandler.mock.lastCall?.[0];
    const done = vi.fn();
    expect(device?.({} as Electron.DevicePermissionHandlerHandlerDetails)).toBe(false);
    display?.({} as Electron.DisplayMediaRequestHandlerHandlerRequest, done);
    expect(done).toHaveBeenCalledExactlyOnceWith(null);
  });
});
