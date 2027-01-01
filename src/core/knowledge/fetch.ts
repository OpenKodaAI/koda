import { isAbsolute, join, relative } from 'node:path';
import { digest, digestFile } from './digest';
import * as z from 'zod';
import { httpsRepository, validateRef } from '../code';
import { isSensitiveFile } from '../guardrails';
import { KodaError } from '../kernel';
import { connectors, isForge, readConnector, throttle } from './connectors';
import { walk, checkRoot, readLocal } from './folder';
import { selection, type Item } from './records';
import type { KnowledgeDeps } from './ports';

export interface InputFile {
  externalId: string;
  title: string;
  size: number;
  mtime?: number;
  path?: string;
  url?: string | undefined;
  mime?: string;
  read(): Promise<Uint8Array>;
}
export interface Fetch {
  files: AsyncIterable<InputFile>;
  cursor?: string | undefined;
  removed?: string[] | undefined;
  unchanged?: boolean;
  etag?: string | undefined;
  lastModified?: string | undefined;
  truncated?: boolean;
}
export { digest };
export function address(d: KnowledgeDeps, raw: string, repo = false) {
  if (d.redactor.containsSecret(raw))
    throw new KodaError(repo ? 'knowledge.repo_scheme' : 'knowledge.invalid_url');
  if (repo) return httpsRepository(raw).href;
  if (!URL.canParse(raw)) throw new KodaError('knowledge.invalid_url');
  const url = new URL(raw);
  if (!url.hostname || url.username || url.password || !['http:', 'https:'].includes(url.protocol))
    throw new KodaError('knowledge.invalid_url');
  url.hash = '';
  return url.href;
}
export function refOf(input = 'HEAD') {
  validateRef(input);
  return input;
}
function raw(
  externalId: string,
  title: string,
  bytes: Uint8Array,
  meta: Partial<InputFile> = {},
): InputFile {
  return { ...meta, externalId, title, size: bytes.length, read: async () => bytes };
}
async function* one(doc: InputFile) {
  yield doc;
}
export async function uploadBytes(d: KnowledgeDeps, id: string, signal: AbortSignal) {
  const info = d.blobs.resolve(id);
  if (!info || info.size > 100_000_000) throw new KodaError('blob.not_found');
  const bytes = await readLocal(info.path, info.path, () => true, 100_000_000, signal);
  if ('blb_' + (await digestFile(bytes)) !== id) throw new KodaError('blob.not_found');
  return bytes;
}
async function git(d: KnowledgeDeps, i: Item, signal: AbortSignal): Promise<Fetch> {
  if (i.source_brand && !i.source_account_id) throw new KodaError('integrations.not_connected');
  const config = z.object({ ref: z.string() }).parse(JSON.parse(i.source_selection ?? '{}'));
  const path = isAbsolute(i.location) ? await checkRoot(i.location, d.allowed) : null;
  const source = path
    ? { path }
    : {
        url: address(d, i.location, true),
        ...(i.source_account_id ? { accountId: i.source_account_id } : {}),
      };
  const result = await d.git.read({
    itemId: i.id,
    agentId: i.agent_id,
    source,
    ref: refOf(config.ref),
    ...(i.sync_cursor ? { previous: i.sync_cursor } : {}),
    signal,
  });
  async function* files() {
    for await (const file of result.files) {
      signal.throwIfAborted();
      if (
        !file.name ||
        file.name.startsWith('/') ||
        file.name.includes('\\') ||
        file.name.split('/').some((p) => !p || p === '..' || p === '.git') ||
        isSensitiveFile(file.name)
      )
        continue;
      const resolved = path ? join(path, file.name) : null;
      if (path && resolved && (relative(path, resolved).startsWith('..') || !d.allowed(resolved)))
        continue;
      yield raw(file.name, file.name, file.bytes, resolved ? { path: resolved } : {});
    }
  }
  return {
    files: files(),
    cursor: result.revision,
    removed: result.removed,
    ...(result.truncated ? { truncated: true } : {}),
  };
}
async function repositories(d: KnowledgeDeps, i: Item, signal: AbortSignal): Promise<Fetch> {
  const selected = selection(i);
  const read = (location: string) =>
    git(
      d,
      {
        ...i,
        location,
        source_selection: JSON.stringify({ ref: 'HEAD' }),
        sync_cursor: selected.length === 1 ? i.sync_cursor : null,
      },
      signal,
    );
  for (const { externalId } of selected) address(d, externalId, true);
  if (selected.length === 1) return read(selected[0]!.externalId);
  async function* files() {
    for (const { externalId } of selected) {
      const snapshot = await read(externalId);
      for await (const file of snapshot.files)
        yield {
          ...file,
          externalId: JSON.stringify([externalId, file.externalId]),
          title: externalId + '/' + file.title,
        };
      if (snapshot.truncated) throw new KodaError('knowledge.truncated');
    }
  }
  return { files: files() };
}
async function fromConnector(
  d: KnowledgeDeps,
  i: Item,
  signal: AbortSignal,
  wait: ReturnType<typeof throttle>,
): Promise<Fetch> {
  if (!i.source_brand || !i.source_account_id) throw new KodaError('integrations.not_connected');
  const account = connectors(d.accounts).require(i.source_brand, i.source_account_id);
  if (isForge(i.source_brand)) return repositories(d, i, signal);
  const res = await readConnector(account, selection(i), i.sync_cursor ?? undefined, signal, wait);
  async function* files() {
    for (const doc of res.docs)
      yield raw(doc.externalId, doc.title, doc.bytes, {
        mime: doc.mime,
        url: doc.url ? address(d, doc.url) : undefined,
      });
  }
  return { files: files(), cursor: res.cursor, removed: res.removed, truncated: res.truncated };
}
export function fetcher(d: KnowledgeDeps) {
  const wait = throttle(d.clock);
  return async (i: Item, signal: AbortSignal): Promise<Fetch> => {
    if (i.origin === 'git') return git(d, i, signal);
    if (i.origin === 'local-folder') {
      const config = z
        .object({ include: z.array(z.string()) })
        .parse(JSON.parse(i.source_selection ?? '{"include":[]}'));
      return { files: walk(i.location, config.include, d.allowed, signal) };
    }
    if (i.origin === 'url') {
      const res = await d.link({
        url: address(d, i.location),
        ...(i.etag ? { etag: i.etag } : {}),
        ...(i.last_modified ? { lastModified: i.last_modified } : {}),
        signal,
      });
      if (res.status === 304) return { unchanged: true, files: (async function* () {})() };
      if (res.bytes.length > 10_000_000) throw new KodaError('knowledge.too_large');
      if (!/^(text\/|application\/(pdf|json|xml|vnd\.))/i.test(res.mime))
        throw new KodaError('knowledge.unsupported_type');
      const url = address(d, res.url);
      return {
        files: one(raw(i.location, i.name, res.bytes, { url, mime: res.mime.split(';')[0]! })),
        etag: res.etag,
        lastModified: res.lastModified,
      };
    }
    if (i.origin === 'connector') return fromConnector(d, i, signal, wait);
    if (!i.blob_id) throw new KodaError('blob.not_found');
    const path = d.originalPath?.(i.blob_id);
    const bytes = await uploadBytes(d, i.blob_id, signal);
    return { files: one(raw(i.blob_id, i.name, bytes, path ? { path } : {})) };
  };
}
