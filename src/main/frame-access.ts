import type { WebContents, WebFrameMain } from 'electron';
import { MAIN_TO_CORE_CALLS, type MainCallParams } from '@koda/contracts/host-bridge';
import type { MainClock } from './crash-history';
import {
  parseFrameUrl,
  frameResponse,
  pageResponse,
  unavailable,
  type FrameUrl,
} from './frame-protocol';
import { frameProxy, connectHosts, canConnect } from './frame-proxy';

interface FrameApi {
  clientForWindow(windowId: number): string | undefined;
  clock: MainClock;
  platform: NodeJS.Platform;
  setProxy(config: Electron.ProxyConfig): Promise<void>;
  callCore(
    method: 'artifacts.resolveFrame' | 'frames.resolve',
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown>;
}
interface Lease {
  key: number;
  window: WebContents;
  clientId: string;
  url: string;
  target: FrameUrl;
  phase: 'pending' | 'loading' | 'active';
  mounted?: 'artifact' | 'mcp-app';
  hosts: ReadonlySet<string>;
  cancel(): void;
  expires: number;
  touchAt: number;
  committing?: Promise<void>;
  finishCommit?: () => void;
}
interface Ticket {
  lease: Lease;
  make: () => Promise<Response>;
  cancel(): void;
}
const TTL = 600_000;
const CHECK = 1_000;
const TIMEOUT = 10_000;
type RequestInfo = Electron.OnBeforeRequestListenerDetails;
type Action = MainCallParams<'frames.resolve'>['action'];

export function createFrameAccess(api: FrameApi, devServerUrl?: string) {
  const origin = devServerUrl ? new URL(devServerUrl).origin : 'app://koda';
  const proxy = frameProxy(api.setProxy, api.platform, devServerUrl);
  const leases = new Map<number, Lease>();
  const tickets = new Map<string, Set<Ticket>>();

  function valid(item: Lease) {
    const wc = item.window;
    return (
      leases.get(item.key) === item &&
      !wc.isDestroyed() &&
      api.clientForWindow(wc.id) === item.clientId &&
      api.clock.now() < item.expires
    );
  }
  function removeTicket(url: string, t: Ticket) {
    t.cancel();
    const queue = tickets.get(url);
    queue?.delete(t);
    if (!queue?.size) tickets.delete(url);
  }
  function publish(url: string, lease: Lease, make: Ticket['make']) {
    const queue = tickets.get(url) ?? new Set<Ticket>();
    tickets.set(url, queue);
    const ticket = {
      lease,
      make,
      cancel: api.clock.setTimer(TIMEOUT, () => removeTicket(url, ticket)),
    };
    queue.add(ticket);
  }
  async function serve(request: Request) {
    const ticket = tickets.get(request.url)?.values().next().value;
    if (!ticket || request.method !== 'GET') return unavailable();
    removeTicket(request.url, ticket);
    if (!valid(ticket.lease)) return unavailable();
    return ticket.make().catch(unavailable);
  }

  async function control(item: Lease, action: Action) {
    const schema = MAIN_TO_CORE_CALLS['frames.resolve'];
    const raw = await api.callCore(
      'frames.resolve',
      { id: item.target.id, clientId: item.clientId, action },
      schema.timeoutMs,
    );
    return schema.result.parse(raw);
  }
  function release(item: Lease) {
    if (leases.get(item.key) !== item) return;
    leases.delete(item.key);
    item.finishCommit?.();
    item.cancel();
    for (const [url, queue] of tickets)
      for (const t of queue) if (t.lease === item) removeTicket(url, t);
    void proxy.release(item.key).catch(() => {});
    if (item.mounted) void control(item, 'unmount').catch(() => {});
  }
  function forget(windowId: number) {
    for (const item of leases.values()) if (item.window.id === windowId) release(item);
  }
  async function refresh(item: Lease) {
    const result = await control(item, 'touch').catch(() => null);
    if (!valid(item) || !result?.kind || result.kind !== item.mounted) return false;
    const allowed = connectHosts(result.connectDomains);
    if (allowed.size !== item.hosts.size || [...allowed].some((host) => !item.hosts.has(host)))
      return false;
    item.expires = api.clock.now() + TTL;
    item.touchAt = api.clock.now() + TTL / 2;
    return true;
  }
  function sameDocument(item: Lease, frame: WebFrameMain) {
    return frame.frameTreeNodeId === item.key && frame.url.split('#', 1)[0] === item.url;
  }
  // Chromium can request parser assets before WebFrameMain reports the committed URL.
  // A navigation event only wakes waiters. Authorization still requires the original frame.
  function waitForCommit(item: Lease) {
    return (item.committing ??= new Promise<void>((resolve) => {
      const check = (_event: Electron.Event, url: string) => {
        if (url === item.url) finish();
      };
      const finish = () => {
        item.window.off('did-frame-navigate', check);
        delete item.finishCommit;
        resolve();
      };
      item.finishCommit = finish;
      item.window.on('did-frame-navigate', check);
    }));
  }
  async function watch(item: Lease) {
    item.finishCommit?.();
    if (!valid(item) || !item.window.mainFrame.frames.some((child) => sameDocument(item, child)))
      return release(item);
    if (item.target.kind === 'frame' && item.touchAt <= api.clock.now() && !(await refresh(item)))
      return release(item);
    if (valid(item))
      item.cancel = api.clock.setTimer(CHECK, () => void watch(item).catch(() => release(item)));
  }
  function begin(
    window: WebContents,
    frame: WebFrameMain | null,
    initiator: WebFrameMain | null,
    url: string,
  ) {
    if (!frame || frame.parent !== window.mainFrame || initiator !== window.mainFrame) return false;
    if (frame.url && frame.url !== 'about:blank') return false;
    const target = parseFrameUrl(url);
    const key = frame.frameTreeNodeId;
    const clientId = api.clientForWindow(window.id);
    if (!target || !clientId || leases.has(key) || !window.mainFrame.url.startsWith(origin + '/'))
      return false;
    const item: Lease = {
      key,
      window,
      clientId,
      url,
      target,
      phase: 'pending',
      hosts: new Set(),
      cancel: api.clock.setTimer(TIMEOUT, () => release(item)),
      expires: api.clock.now() + TIMEOUT,
      touchAt: Infinity,
    };
    leases.set(key, item);
    return true;
  }

  async function page(item: Lease, path: string, entry: boolean, offset: number) {
    if (!valid(item)) return null;
    const schema = MAIN_TO_CORE_CALLS['artifacts.resolveFrame'];
    const params = { clientId: item.clientId, token: item.target.id, path, offset, entry };
    const raw = await api.callCore('artifacts.resolveFrame', params, schema.timeoutMs);
    return valid(item) ? schema.result.parse(raw) : null;
  }
  async function prepare(item: Lease): Promise<Ticket['make'] | undefined> {
    if (item.target.kind === 'artifact') {
      const path = item.target.path;
      const first = await page(item, path, true, 0);
      if (first?.mime !== 'text/html') return;
      return () =>
        pageResponse((offset) =>
          offset ? page(item, path, true, offset) : Promise.resolve(first),
        );
    }
    const content = await control(item, 'mount');
    if (!content?.kind) return;
    if (!valid(item)) {
      void control(item, 'unmount').catch(() => {});
      return;
    }
    item.mounted = content.kind;
    if (content.kind === 'mcp-app') {
      item.hosts = connectHosts(content.connectDomains);
      if (item.hosts.size) await proxy.set(item.key, item.hosts);
    }
    return async () => frameResponse(content);
  }
  async function mount(item: Lease, request: RequestInfo) {
    if (item.phase !== 'pending' || item.url !== request.url || request.method !== 'GET')
      return false;
    item.phase = 'loading';
    const make = await prepare(item);
    if (!make || !valid(item)) return false;
    item.phase = 'active';
    item.cancel();
    item.expires = api.clock.now() + TTL;
    item.touchAt = api.clock.now() + TTL / 2;
    item.cancel = api.clock.setTimer(CHECK, () => void watch(item).catch(() => release(item)));
    publish(request.url, item, make);
    return true;
  }
  async function resource(item: Lease, request: RequestInfo) {
    if (item.phase !== 'active') return false;
    if (request.url.startsWith('data:') || request.url.startsWith('blob:')) return true;
    if (item.target.kind === 'frame') {
      if (!canConnect(request.url, item.hosts)) return false;
      if (await refresh(item)) return true;
      release(item);
      return false;
    }
    const target = parseFrameUrl(request.url);
    if (target?.kind !== 'artifact' || target.id !== item.target.id || request.method !== 'GET')
      return false;
    publish(request.url, item, () =>
      pageResponse((offset) => page(item, target.path, false, offset)),
    );
    return true;
  }
  async function request(details: RequestInfo) {
    const frame = details.frame;
    if (!frame) return false;
    const item = leases.get(frame.frameTreeNodeId);
    if (
      !item ||
      !valid(item) ||
      item.window.id !== details.webContentsId ||
      frame.parent !== item.window.mainFrame
    )
      return false;
    if (details.resourceType !== 'subFrame') {
      if (
        item.phase === 'active' &&
        item.target.kind === 'artifact' &&
        (!frame.url || frame.url === 'about:blank') &&
        details.url.startsWith('koda-artifact:')
      ) {
        await waitForCommit(item);
        if (!valid(item) || frame.detached || frame.parent !== item.window.mainFrame) return false;
      }
      return sameDocument(item, frame) && resource(item, details);
    }
    const ok = await mount(item, details).catch(() => false);
    if (!ok && item.phase !== 'active') release(item);
    return ok;
  }
  return { begin, request, serve, start: proxy.start, forget };
}
export type FrameAccess = ReturnType<typeof createFrameAccess>;
