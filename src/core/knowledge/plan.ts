import { isAbsolute, join } from 'node:path';
import { KodaError } from '../kernel';
import type { ChunkInput } from '../memory';
import type { ReadingMode } from './consent';
import { convert } from './convert';
import type { Fetch, InputFile } from './fetch';
import { digestFile } from './digest';
import { Pause, type Task } from './media';
import { unpack } from './archive';

interface Previous {
  mime: string;
  id: number;
  external_id: string;
  mtime: number | null;
  size_bytes: number;
  content_hash: string;
  tainted: number;
  status: string;
  count: number;
}
export interface Document {
  externalId: string;
  title: string;
  mime: string;
  size: number;
  mtime: number | null;
  hash: string;
  tainted: boolean;
  url: string | null;
  chunks: ChunkInput[];
  failure: string | null;
  prior: number | null;
}
function available(task: Task) {
  const { d, i } = task;
  const { total, own } = d.db.conn
    .prepare('SELECT count(*) total,coalesce(sum(agent_id=?),0) own FROM knowledge_chunks')
    .get(i.agent_id) as { total: number; own: number };
  return Math.min(100000 - own, 500000 - total);
}
function affected(mode: ReadingMode, mime: string) {
  if (typeof mode === 'boolean') return mode;
  if (mime === 'application/pdf' || mime.startsWith('image/')) return mode !== 'audio';
  return mode !== 'images' && /^(audio|video)\//.test(mime);
}

function reusable(prior: Previous | undefined, mode: ReadingMode): prior is Previous {
  if (!prior || affected(mode, prior.mime)) return false;
  return prior.status === 'indexed' || typeof mode === 'string';
}

function reportTruncation({ i, warnings }: Task) {
  if (i.origin === 'connector' && i.last_synced_at !== null)
    throw new KodaError('knowledge.truncated');
  warnings.add('knowledge.truncated');
}
export async function plan(task: Task, source: Fetch, mode: ReadingMode) {
  const { d, i, signal } = task;
  const rows = d.db.conn
    .prepare(
      'SELECT d.*, (SELECT count(*) FROM knowledge_chunks c WHERE c.doc_id=d.id) count FROM knowledge_docs d WHERE item_id=?',
    )
    .all(i.id) as Previous[];
  const old = new Map(rows.map((r) => [r.external_id, r]));
  const changed: Document[] = [],
    marks = new Map<number, boolean>();
  let total = 0,
    remaining = available(task),
    seen = 0,
    truncated = !!source.truncated;
  const limit = i.origin === 'connector' ? 2000 : 5000;
  const removed = source.removed ? new Set(source.removed) : null;
  // A delta's limit includes unchanged documents retained from the prior snapshot.
  let retained = removed ? rows.filter((r) => !removed.has(r.external_id)).length : 0;
  const max = i.origin === 'git' ? 1000000 : i.origin === 'local-folder' ? 20000000 : 100000000;
  async function visit(file: InputFile, depth = 0, mark = false): Promise<void> {
    signal.throwIfAborted();
    const { externalId, size, mtime, path } = file;
    if (!externalId || externalId.length > 4096 || externalId.startsWith('\x01'))
      throw new KodaError('knowledge.unsupported_type');
    const prior = old.get(externalId);
    if (removed && (!prior || removed.has(externalId)) && ++retained > limit) {
      truncated = true;
      return;
    }
    old.delete(externalId);
    const tainted = (hash: string) => mark || !!(path && d.taint.fileMarked(path, null, hash));
    function keep(row: Previous) {
      const value = tainted(row.content_hash);
      if (!!row.tainted !== value) marks.set(row.id, value);
    }
    if (
      reusable(prior, mode) &&
      mtime !== undefined &&
      mtime === prior.mtime &&
      size === prior.size_bytes
    )
      return keep(prior);
    const doc: Document = {
      externalId,
      title: d.redactor.redact(file.title).text.slice(0, 4096),
      size,
      mtime: mtime ?? null,
      url: file.url ?? null,
      prior: prior?.id ?? null,
      hash: '',
      mime: 'application/octet-stream',
      tainted: mark,
      chunks: [],
      failure: null,
    };
    try {
      if (size > max) throw new KodaError('knowledge.too_large');
      const bytes = await file.read();
      doc.hash = await digestFile(bytes);
      if (reusable(prior, mode) && doc.hash === prior.content_hash) return keep(prior);
      doc.tainted = tainted(doc.hash);
      const probe = await d.media.probe(bytes, doc.title.slice(0, 512), signal);
      doc.mime =
        probe.mime === 'text/plain' && file.mime?.startsWith('text/') ? file.mime : probe.mime;
      if (doc.mime === 'application/zip' || doc.mime === 'application/x-tar') {
        const result = await unpack(d.worker, bytes, doc.mime, signal);
        if (!result.office) {
          if (depth >= 2) throw new KodaError('knowledge.unsupported_type');
          for (const entry of result.files) {
            if (++seen > limit) {
              truncated = true;
              break;
            }
            await visit(
              {
                externalId: externalId + '/' + entry.name,
                title: entry.name,
                size: entry.bytes.length,
                read: async () => entry.bytes,
              },
              depth + 1,
              doc.tainted,
            );
          }
          return;
        }
        doc.mime = result.office;
      }
      Object.assign(doc, await convert(task, doc.title, doc.mime, bytes));
    } catch (e) {
      signal.throwIfAborted();
      if (
        e instanceof Pause ||
        (e instanceof KodaError &&
          (e.retryable || (!e.code.startsWith('knowledge.') && !e.code.startsWith('upload.'))))
      )
        throw e;
      if (!depth && (i.origin === 'upload' || i.origin === 'url'))
        throw e instanceof KodaError ? e : new KodaError('knowledge.unsupported_type');
      doc.failure = e instanceof KodaError ? e.code : 'knowledge.unsupported_type';
    }
    remaining += prior?.count ?? 0;
    if (doc.chunks.length > remaining) {
      truncated = true;
      doc.chunks.length = Math.max(0, remaining);
      if (!doc.chunks.length) doc.failure = 'knowledge.truncated';
    }
    remaining -= doc.chunks.length;
    changed.push(doc);
  }
  for await (const file of source.files) {
    if (++seen > limit || (file.size <= max && (total += file.size) > 2_000_000_000)) {
      truncated = true;
      break;
    }
    await visit(file);
  }
  if (truncated) reportTruncation(task);
  if (removed && i.origin === 'git' && isAbsolute(i.location)) {
    for (const row of old.values()) {
      if (removed.has(row.external_id)) continue;
      const path = join(i.location, row.external_id);
      const value = d.taint.fileMarked(path, null, row.content_hash);
      if (!!row.tainted !== value) marks.set(row.id, value);
    }
  }
  const expired = [...old.values()]
    .filter((row) => (removed ? removed.has(row.external_id) : !truncated))
    .map((r) => r.id);
  const replaced = new Set([...expired, ...changed.map((row) => row.prior)]);
  const kept = rows.filter((row) => !replaced.has(row.id));
  const docs = kept.length + changed.length;
  const skipped =
    kept.filter((row) => row.status !== 'indexed').length +
    changed.filter((row) => row.failure).length;
  const chunks =
    kept.reduce((n, row) => n + row.count, 0) +
    changed.reduce((n, row) => n + row.chunks.length, 0);
  return {
    docs,
    skipped,
    chunks,
    changed,
    marks,
    expired,
    added: changed.filter((c) => !c.prior).length,
  };
}
export type Plan = Awaited<ReturnType<typeof plan>>;
