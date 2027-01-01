import { basename } from 'node:path';
import * as z from 'zod';
import {
  FRAME_BOOTSTRAP,
  FRAME_SNAPSHOT_LIFETIME_MS as lifetime,
} from '@koda/contracts/security/frame-csp';
import type { MainCallParams, MainCallResult } from '@koda/contracts/host-bridge';
import type { ContextCaller } from '@koda/contracts/rpc/context-service';
import { KodaError } from '../kernel';
import { frameMime, validName } from './frame-asset';
import { frameStorage, type FrameStorage } from './frame-store';
import { inliner } from './frame-inline';
import type { ArtifactFrames, ArtifactSnapshot, FrameDeps, FrameRegistration } from './ports';

const MCP_LIMIT = 2 * 1024 * 1024;
const checkedResource = z.object({
  html: z.string().max(MCP_LIMIT),
  connectDomains: z.array(z.string().max(2048).min(1)).max(64),
});
type Item = {
  clientId: string;
  check: () => void;
  expires: number;
  cancel: () => void;
} & (
  | { type: 'page'; entry: string; storage: FrameStorage }
  | {
      type: 'frame';
      kind: 'artifact' | 'mcp-app';
      data: Buffer;
      connectDomains: string[];
      mounted: boolean;
    }
);

function denied(): never {
  throw new KodaError('rpc.forbidden');
}

export function createArtifactFrames(deps: FrameDeps) {
  const entries = new Map<string, Item>();
  const documents = inliner(deps);
  const storage = frameStorage(deps);
  let closed = false;
  const closing = new Set<Promise<void>>();

  function remove(id: string, item: Item) {
    if (entries.get(id) !== item) return;
    entries.delete(id);
    item.cancel();
    if (item.type === 'page') {
      const done = item.storage.close().catch(() => {});
      closing.add(done);
      void done.then(() => closing.delete(done));
    }
  }
  function renew(id: string, item: Item) {
    item.cancel();
    item.expires = deps.clock.now() + lifetime;
    item.cancel = deps.clock.setTimer(lifetime, () => remove(id, item));
  }
  function remember(item: Item) {
    if (closed || !item.clientId) denied();
    item.check();
    const id = Buffer.from(deps.random(16)).toString('hex');
    if (!/^[a-f0-9]{32}$/.test(id) || entries.has(id)) denied();
    entries.set(id, item);
    renew(id, item);
    return id;
  }
  function current(id: string, clientId: string | undefined) {
    const item = entries.get(id);
    if (!item || item.clientId !== clientId) return;
    try {
      if (deps.clock.now() < item.expires) {
        item.check();
        return item;
      }
    } catch {
      // A revoked grant, pruned owner or disconnected server invalidates this token.
    }
    remove(id, item);
  }
  async function url(source: ArtifactSnapshot, clientId: string) {
    const entry = basename(source.artifact.path);
    if (!validName(entry)) denied();
    const frozen = storage();
    try {
      await frozen.capture(entry, source);
      const id = remember({
        type: 'page',
        clientId,
        entry,
        check: source.check,
        storage: frozen,
        expires: 0,
        cancel() {},
      });
      return 'koda-artifact://' + id + '/' + encodeURIComponent(entry);
    } catch (error) {
      await frozen.close();
      throw error;
    }
  }
  async function resolve(
    input: MainCallParams<'artifacts.resolveFrame'>,
  ): Promise<MainCallResult<'artifacts.resolveFrame'>> {
    const { token, path, entry, clientId, offset = 0 } = input;
    const item = current(token, clientId);
    if (item?.type !== 'page' || !validName(path) || (entry && item.entry !== path)) return null;
    const found = await item.storage.read(path, offset).catch(() => null);
    if (!found || current(token, clientId) !== item) return null;
    return { ...found, mime: path === item.entry ? 'text/html' : frameMime(path) };
  }
  async function inline(source: ArtifactSnapshot) {
    return deps.inlinePage({
      source: source.blobId,
      artifactId: source.artifact.id,
      version: source.version,
      check: source.check,
      async make() {
        const { html, omitted } = await documents.inline(source);
        return { data: Buffer.from('<script>' + FRAME_BOOTSTRAP + '</script>' + html), omitted };
      },
    });
  }
  async function resource(
    input: FrameRegistration,
    caller: ContextCaller,
    source?: ArtifactSnapshot,
  ) {
    if (input.kind === 'artifact') {
      if (!source) denied();
      const { html } = await documents.inline(source);
      return { data: Buffer.from(html), connectDomains: [], check: source.check };
    }
    const app = await deps.mcpResource?.(input.mcpResource, caller);
    const parsed = checkedResource.safeParse(app);
    if (!app || !parsed.success || Buffer.byteLength(parsed.data.html) > MCP_LIMIT) denied();
    return {
      data: Buffer.from(parsed.data.html),
      connectDomains: parsed.data.connectDomains,
      check: () => app.check(),
    };
  }
  async function register(
    input: FrameRegistration,
    caller: ContextCaller,
    source?: ArtifactSnapshot,
  ) {
    if (caller.principal !== 'local-desktop' && caller.principal !== 'system') denied();
    const payload = await resource(input, caller, source);
    const id = remember({
      type: 'frame',
      kind: input.kind,
      clientId: caller.clientId,
      mounted: false,
      expires: 0,
      cancel() {},
      ...payload,
    });
    return { value: { url: 'koda-frame://' + id + '/' }, changeSeq: deps.feed.head() };
  }
  async function resolveMcp(
    input: MainCallParams<'frames.resolve'>,
  ): Promise<MainCallResult<'frames.resolve'>> {
    const { id, clientId, action = 'mount' } = input;
    const item = current(id, clientId);
    if (item?.type !== 'frame' || (action === 'mount') === item.mounted) return null;
    item.mounted = action !== 'unmount';
    renew(id, item);
    return {
      kind: item.kind,
      connectDomains: item.connectDomains,
      data: action === 'mount' ? item.data.toString('base64') : '',
    };
  }
  async function stop() {
    closed = true;
    for (const [id, item] of entries) remove(id, item);
    await Promise.all([documents.stop(), ...closing]);
  }
  return { url, resolve, inline, register, resolveMcp, stop } satisfies ArtifactFrames & {
    resolveMcp: typeof resolveMcp;
  };
}
