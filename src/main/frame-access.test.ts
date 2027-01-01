import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import type { WebContents, WebFrameMain } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { FakeMainClock } from './fake-core.test-support';
import { createFrameAccess } from './frame-access';

function fixture(platform: NodeJS.Platform = 'darwin') {
  const clock = new FakeMainClock();
  const client = 'desktop1';
  const connectDomains = [
    'https://api.vendor.test',
    'https://127.0.0.1',
    'https://localhost',
    'https://wrong.test:444',
    'https://*.wild.test',
    'https://one.test;*.wild.test',
    'https://[::1]',
    'https://a.test,evil.test',
  ];
  const page = 'app://koda/index.html';
  const url = 'koda-frame://' + 'a'.repeat(32) + '/';
  const entry = 'koda-artifact://' + 'b'.repeat(32) + '/index.html';
  const top = { frameTreeNodeId: 1, url: page, frames: [] as WebFrameMain[] };
  function frame(id: number) {
    const child = {
      frameTreeNodeId: id,
      url: 'about:blank',
      parent: top,
      top,
      detached: false,
      isDestroyed: () => false,
    };
    const handle = child as unknown as WebFrameMain;
    top.frames.push(handle);
    return { child, handle };
  }
  const events = new EventEmitter();
  const contents = Object.assign(events, {
    id: 33,
    mainFrame: top,
    isDestroyed: () => false,
  }) as unknown as WebContents;
  const main = top as unknown as WebFrameMain;
  const scripts: string[] = [];
  const configs: Electron.ProxyConfig[] = [];
  const api = {
    clock,
    clientForWindow: (id: number) => (id === 33 ? client : undefined),
    callCore: vi.fn(async (method: string, params: unknown) => {
      const p = params as { action?: string; entry?: boolean; path?: string };
      const data = Buffer.from('<h1>OK</h1>');
      if (method === 'frames.resolve')
        return {
          kind: 'mcp-app',
          data: p.action === 'mount' ? data.toString('base64') : '',
          connectDomains,
        };
      if (method === 'artifacts.resolveFrame' && (!p.entry || p.path === 'index.html'))
        return {
          mime: p.entry ? 'text/html' : 'text/css',
          data: data.toString('base64'),
          size: data.length,
        };
      return null;
    }),
    platform,
    setProxy: async (config: Electron.ProxyConfig) => {
      configs.push(config);
      scripts.push(config.pacScript ?? '');
    },
  };
  const access = createFrameAccess(api);
  const navigation = (frame: WebFrameMain, url: string) => access.begin(contents, frame, main, url);
  const request = (
    frame: WebFrameMain,
    url: string,
    resourceType: Electron.OnBeforeRequestListenerDetails['resourceType'] = 'subFrame',
  ) =>
    access.request({
      frame,
      url,
      method: 'GET',
      webContents: contents,
      webContentsId: contents.id,
      resourceType,
      initiatorOrigin: resourceType === 'subFrame' ? 'app://koda' : 'null',
    } as Electron.OnBeforeRequestListenerDetails);
  function proxy(host: string) {
    const encoded = scripts.at(-1)?.split(',')[1] ?? '';
    const script = Buffer.from(encoded, 'base64').toString();
    return runInNewContext(script + '; FindProxyForURL("https://"+host,host)', { host }) as string;
  }
  return {
    events,
    configs,
    api,
    access,
    entry,
    frame,
    clock,
    url,
    page,
    navigation,
    request,
    proxy,
    top,
  };
}

describe('L03 AC 55: frame authorization', () => {
  it('waits for the matching artifact document before publishing parser requests', async () => {
    const t = fixture();
    const page = t.frame(3);
    expect(t.navigation(page.handle, t.entry)).toBe(true);
    expect(await t.request(page.handle, t.entry)).toBe(true);
    await (await t.access.serve(new Request(t.entry))).arrayBuffer();
    const sheet = t.entry.replace('index.html', 'style.css');
    const pending = t.request(page.handle, sheet, 'stylesheet');
    t.events.emit('did-frame-navigate', {}, t.url);
    expect((await t.access.serve(new Request(sheet))).status).toBe(404);
    page.child.url = t.entry;
    t.events.emit('did-frame-navigate', {}, t.entry);
    expect(await pending).toBe(true);
    expect((await t.access.serve(new Request(sheet))).status).toBe(200);
    expect(t.events.listenerCount('did-frame-navigate')).toBe(0);
  });
  it('rejects pending styles when the document disappears before commit', async () => {
    const t = fixture();
    const page = t.frame(3);
    expect(t.navigation(page.handle, t.entry)).toBe(true);
    expect(await t.request(page.handle, t.entry)).toBe(true);
    await (await t.access.serve(new Request(t.entry))).arrayBuffer();
    const sheet = t.entry.replace('index.html', 'style.css');
    const pending = t.request(page.handle, sheet, 'stylesheet');
    t.access.forget(33);
    page.child.url = t.entry;
    t.events.emit('did-frame-navigate', {}, t.entry);
    expect(await pending).toBe(false);
    expect((await t.access.serve(new Request(sheet))).status).toBe(404);
    expect(t.events.listenerCount('did-frame-navigate')).toBe(0);
  });
  it('L03 AC 55: Linux opens exact HTTPS ports only until release without an implicit loopback bypass', async () => {
    const t = fixture('linux');
    const deny = {
      mode: 'fixed_servers',
      proxyRules: '127.0.0.1:9',
      proxyBypassRules: '<-loopback>',
    };
    await t.access.start();
    expect(t.configs.at(-1)).toEqual(deny);
    const widget = t.frame(2);
    expect(t.navigation(widget.handle, t.url)).toBe(true);
    expect(await t.request(widget.handle, t.url)).toBe(true);
    expect(t.configs.at(-1)).toEqual({
      ...deny,
      proxyBypassRules: '<-loopback>;https://api.vendor.test:443',
    });
    t.access.forget(33);
    await vi.waitFor(() => expect(t.configs.at(-1)).toEqual(deny));
  });

  it('limits the Linux development server to its own origin and HMR socket', async () => {
    const t = fixture('linux');
    const access = createFrameAccess(t.api, 'http://localhost:5173/app');
    await access.start();
    expect(t.configs.at(-1)?.proxyBypassRules).toBe(
      '<-loopback>;http://localhost:5173;ws://localhost:5173',
    );
  });
  it('L03 AC 55: permits one initial target and isolates PAC and HTTPS grants by frame', async () => {
    const t = fixture();
    await t.access.start();
    expect(t.proxy('api.vendor.test')).toBe('PROXY 127.0.0.1:9');
    const widget = t.frame(2);
    const page = t.frame(3);
    for (const [target, url] of [
      [widget, t.url],
      [page, t.entry],
    ] as const) {
      expect(t.navigation(target.handle, url)).toBe(true);
      expect(t.navigation(target.handle, url)).toBe(false);
      expect(await t.request(target.handle, url)).toBe(true);
      target.child.url = url;
      const response = await t.access.serve(new Request(url));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('<h1>OK</h1>');
      expect((await t.access.serve(new Request(url))).status).toBe(404);
      expect(t.navigation(target.handle, url)).toBe(false);
      expect(await t.request(target.handle, url)).toBe(false);
    }
    expect(t.proxy('api.vendor.test')).toBe('DIRECT');
    expect(t.proxy('elsewhere.test')).toBe('PROXY 127.0.0.1:9');
    expect(t.proxy('wrong.test')).toBe('PROXY 127.0.0.1:9');
    expect(await t.request(widget.handle, 'https://api.vendor.test/path', 'xhr')).toBe(true);
    expect(await t.request(page.handle, 'https://api.vendor.test/path', 'xhr')).toBe(false);
    for (const target of [
      'https://127.0.0.1/',
      'https://localhost/',
      'https://api.vendor.test:444/',
      'https://api.vendor.test.evil/',
      'https://u@api.vendor.test/',
      'https://elsewhere.test/',
      'http://api.vendor.test/',
      'koda-blob://forbidden/',
      'app://koda/index.html',
    ]) {
      expect(await t.request(widget.handle, target, 'xhr')).toBe(false);
    }
    const sheet = t.entry.replace('index.html', 'style.css');
    expect(await t.request(page.handle, sheet, 'stylesheet')).toBe(true);
    expect(await t.request(widget.handle, sheet, 'stylesheet')).toBe(false);
    expect(await t.request(page.handle, sheet.replace(/b{32}/, 'd'.repeat(32)), 'stylesheet')).toBe(
      false,
    );
    expect(await t.request(page.handle, 'koda-blob://forbidden/', 'image')).toBe(false);
    expect(await t.request(page.handle, 'koda-img://proxy/a', 'image')).toBe(false);
  });

  it('L03 AC 55: removes DIRECT after a lost renderer and denies later registration reuse', async () => {
    const t = fixture();
    await t.access.start();
    const frame = t.frame(2);
    expect(t.navigation(frame.handle, t.url)).toBe(true);
    expect(await t.request(frame.handle, t.url)).toBe(true);
    frame.child.url = t.url;
    await (await t.access.serve(new Request(t.url))).arrayBuffer();
    expect(t.proxy('api.vendor.test')).toBe('DIRECT');
    t.top.frames.length = 0;
    t.clock.advance(300_000);
    await vi.waitFor(() => expect(t.proxy('api.vendor.test')).toBe('PROXY 127.0.0.1:9'));
    expect(await t.request(frame.handle, 'https://api.vendor.test/', 'xhr')).toBe(false);
    expect(t.api.callCore).toHaveBeenCalledWith(
      'frames.resolve',
      expect.objectContaining({ action: 'unmount' }),
      expect.any(Number),
    );
  });

  it.each(['darwin', 'win32'] as const)(
    'L03 AC 55: %s PAC closes a still-mounted frame when renewal finishes after expiry',
    async (platform) => {
      const t = fixture(platform);
      const host = 'api.vendor.test';
      await t.access.start();
      expect(t.proxy(host)).toBe('PROXY 127.0.0.1:9');
      const widget = t.frame(2);
      expect(t.navigation(widget.handle, t.url)).toBe(true);
      expect(await t.request(widget.handle, t.url)).toBe(true);
      widget.child.url = t.url;
      expect((await t.access.serve(new Request(t.url))).status).toBe(200);
      expect(t.proxy(host)).toBe('DIRECT');
      expect(t.proxy(host + '.other')).toBe('PROXY 127.0.0.1:9');

      // Keep the touch reply queued until the original ten-minute lease has elapsed.
      const halfLease = 5 * 60_000;
      t.clock.advance(halfLease);
      expect(t.api.callCore).toHaveBeenCalledWith(
        'frames.resolve',
        expect.objectContaining({ action: 'touch' }),
        expect.any(Number),
      );
      t.clock.advance(halfLease);
      await vi.waitFor(() => expect(t.proxy(host)).toBe('PROXY 127.0.0.1:9'));
      expect(await t.request(widget.handle, 'https://' + host + '/', 'xhr')).toBe(false);
    },
  );

  it('drops the lease when Chromium replaces the document after a blocked navigation', async () => {
    const t = fixture();
    await t.access.start();
    const frame = t.frame(2);
    expect(t.navigation(frame.handle, t.url)).toBe(true);
    expect(await t.request(frame.handle, t.url)).toBe(true);
    frame.child.url = 'chrome-error://chromewebdata/';
    expect(await t.request(frame.handle, 'https://api.vendor.test/', 'xhr')).toBe(false);
    t.clock.advance(1_000);
    await vi.waitFor(() => expect(t.proxy('api.vendor.test')).toBe('PROXY 127.0.0.1:9'));
  });

  it('revokes an outstanding network allowance if the authorizing resource loses its connect list', async () => {
    const t = fixture();
    await t.access.start();
    const widget = t.frame(2);
    expect(t.navigation(widget.handle, t.url)).toBe(true);
    expect(await t.request(widget.handle, t.url)).toBe(true);
    widget.child.url = t.url;
    t.api.callCore.mockResolvedValue({ kind: 'mcp-app', data: '', connectDomains: [] });
    expect(await t.request(widget.handle, 'https://api.vendor.test/', 'xhr')).toBe(false);
    await vi.waitFor(() => expect(t.proxy('api.vendor.test')).toBe('PROXY 127.0.0.1:9'));
  });

  it('recovers the closed proxy after a transient removal failure', async () => {
    const t = fixture();
    const install = t.api.setProxy;
    let failing = false;
    const access = createFrameAccess({
      ...t.api,
      setProxy: async (script) => {
        if (failing) {
          failing = false;
          throw new Error('session busy');
        }
        await install(script);
      },
    });
    await access.start();
    const frame = t.frame(2);
    const top = frame.handle.parent;
    if (!top) throw new Error('Missing test parent');
    const contents = { id: 33, mainFrame: top, isDestroyed: () => false } as unknown as WebContents;
    expect(access.begin(contents, frame.handle, top, t.url)).toBe(true);
    expect(
      await access.request({
        frame: frame.handle,
        url: t.url,
        method: 'GET',
        webContentsId: 33,
        resourceType: 'subFrame',
      } as Electron.OnBeforeRequestListenerDetails),
    ).toBe(true);
    expect(t.proxy('api.vendor.test')).toBe('DIRECT');
    failing = true;
    access.forget(33);
    await vi.waitFor(() => expect(t.proxy('api.vendor.test')).toBe('PROXY 127.0.0.1:9'));
  });

  it('rejects a substituted entry, revoked registration and a child attempting to navigate itself', async () => {
    const t = fixture();
    await t.access.start();
    const frame = t.frame(2);
    expect(t.access.begin({ id: 4 } as WebContents, frame.handle, frame.handle, t.url)).toBe(false);
    const changed = t.entry.replace('index.html', 'different.html');
    expect(t.navigation(frame.handle, changed)).toBe(true);
    expect(await t.request(frame.handle, changed)).toBe(false);
    const second = t.frame(3);
    t.api.callCore.mockResolvedValue(null);
    expect(t.navigation(second.handle, t.url)).toBe(true);
    expect(await t.request(second.handle, t.url)).toBe(false);
    expect(t.api.callCore).not.toHaveBeenCalledWith(
      'frames.resolve',
      expect.objectContaining({ action: 'unmount' }),
      expect.any(Number),
    );
  });
});
