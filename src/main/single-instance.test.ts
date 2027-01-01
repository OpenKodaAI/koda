import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = Object.assign(new EventEmitter(), {
  requestSingleInstanceLock: vi.fn(() => true),
  isPackaged: false,
  getPath: vi.fn(() => 'support'),
  setPath: vi.fn(),
  commandLine: { hasSwitch: vi.fn(() => true) },
  getApplicationNameForProtocol: vi.fn(() => ''),
  setAsDefaultProtocolClient: vi.fn(() => true),
});
vi.mock('electron', () => ({ app: host }));
const { claimSingleInstance, registerChatProtocol } = await import('./single-instance');

const id = '01JF0000000000000000000000';
const route = '/chat/cnv_' + id;
const uri = 'koda:/' + route;
const message = '?message=msg_' + id;
const session = '?session=ses_' + id;

beforeEach(() => {
  host.removeAllListeners();
  vi.clearAllMocks();
  host.isPackaged = false;
});

function desktop(argv: string[] = [], testHooks = true) {
  const focus = vi.fn();
  let closed = false;
  const window = {
    show: vi.fn(),
    isMinimized: () => false,
    isDestroyed: () => closed,
    focus,
  } as unknown as BrowserWindow;
  const open = vi.fn(() => {
    closed = false;
    return window;
  });
  const navigate = vi.fn();
  const start = claimSingleInstance(open, navigate, argv, testHooks);
  return {
    start,
    open,
    navigate,
    window,
    focus,
    close: () => {
      closed = true;
    },
  };
}

describe('L01 §5.1: singleton profile', () => {
  it('uses the existing development directory before the lock, even with a CLI profile', () => {
    desktop([], false);
    expect(host.setPath).toHaveBeenCalledExactlyOnceWith('userData', join('support', 'Koda Dev'));
    expect(host.setPath).toHaveBeenCalledBefore(host.requestSingleInstanceLock);
  });

  it('leaves the installed profile and the isolated test profile in place', () => {
    host.isPackaged = true;
    desktop([], false);
    host.isPackaged = false;
    desktop([], true);
    expect(host.setPath).not.toHaveBeenCalled();
  });
});

describe('L01 §5.1 and L03 §5.8: desktop deep links', () => {
  it('queues the last valid open-url before ready and opens only one window', () => {
    const { start, open, navigate } = desktop(['koda', uri]);
    const event = { preventDefault: vi.fn() };
    host.emit('open-url', event, uri + message);
    host.emit('open-url', event, uri + session + '&action=delete');
    expect(event.preventDefault).toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    start?.();
    expect(open).toHaveBeenCalledExactlyOnceWith(route + message);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('uses a standalone argv URL among runtime flags and routes later launches to the existing window', () => {
    const { start, open, navigate, window, focus } = desktop(['koda', uri + session, '--flag']);
    start?.();
    expect(open).toHaveBeenCalledExactlyOnceWith(route + session);
    host.emit('second-instance', {}, ['koda', '--flag', uri + message, '--other']);
    expect(focus).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(window, route + message);
    expect(open).toHaveBeenCalledOnce();
  });

  it('rejects commands, embedded URLs, duplicate selectors and ambiguous argv without navigating', () => {
    const { start, open, navigate } = desktop(['koda', '--url=' + uri]);
    start?.();
    expect(open).toHaveBeenCalledExactlyOnceWith(undefined);
    host.emit('second-instance', {}, [uri, uri + session]);
    host.emit('second-instance', {}, ['koda://run/delete']);
    host.emit('open-url', { preventDefault: vi.fn() }, uri + message + '&' + message.slice(1));
    expect(navigate).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
  });

  it('reopens a closed main window directly on the target and ignores a following activate', () => {
    const { start, open, close } = desktop();
    start?.();
    close();
    host.emit('open-url', { preventDefault: vi.fn() }, uri);
    host.emit('activate');
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenLastCalledWith(route);
  });

  it('L01 §5.6: a hidden start opens no window until somebody asks for one', () => {
    const { start, open } = desktop(['koda', '--hidden']);
    start?.({ hidden: true });
    // The login item of an app that already runs.
    host.emit('second-instance', {}, ['koda', '--hidden']);
    expect(open).not.toHaveBeenCalled();
    host.emit('second-instance', {}, ['koda']);
    expect(open).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('L01 §5.6: a hidden start opens for a click on the tray, on the dock and for a link', () => {
    const tray = desktop();
    tray.start?.({ hidden: true });
    tray.start?.show();
    expect(tray.open).toHaveBeenCalledOnce();
    host.removeAllListeners();
    const dock = desktop();
    dock.start?.({ hidden: true });
    host.emit('activate');
    expect(dock.open).toHaveBeenCalledOnce();
    host.removeAllListeners();
    const link = desktop();
    host.emit('open-url', { preventDefault: vi.fn() }, uri);
    link.start?.({ hidden: true });
    expect(link.open).toHaveBeenCalledExactlyOnceWith(route);
  });

  it('L01 §5.6: a person who starts Koda while it gets ready in the tray sees a window', () => {
    const { start, open } = desktop(['koda', '--hidden']);
    host.emit('second-instance', {}, ['koda']);
    start?.({ hidden: true });
    expect(open).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('does not install event handlers in the losing process', () => {
    host.requestSingleInstanceLock.mockReturnValueOnce(false);
    expect(desktop().start).toBeUndefined();
    expect(host.listenerCount('open-url')).toBe(0);
    expect(host.listenerCount('second-instance')).toBe(0);
  });

  it('never alters associations during development or when another application owns the scheme', () => {
    registerChatProtocol();
    expect(host.getApplicationNameForProtocol).not.toHaveBeenCalled();
    host.isPackaged = true;
    host.getApplicationNameForProtocol.mockImplementationOnce(() => {
      throw new Error('association service unavailable');
    });
    registerChatProtocol();
    expect(host.setAsDefaultProtocolClient).not.toHaveBeenCalled();
    host.getApplicationNameForProtocol.mockReturnValueOnce('Another app');
    registerChatProtocol();
    expect(host.setAsDefaultProtocolClient).not.toHaveBeenCalled();
    registerChatProtocol();
    expect(host.getApplicationNameForProtocol).toHaveBeenCalledWith('koda://');
    expect(host.setAsDefaultProtocolClient).toHaveBeenCalledExactlyOnceWith('koda');
  });
});
