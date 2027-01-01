import type { Artifact, ArtifactContent } from '@koda/contracts/entities/artifacts';
import type { InputOf } from '../../procedures';
import { paginate } from '../handlers/lists';
import type { MockState } from '../state';
import { fail, result } from '../kernel';
import {
  classify,
  current,
  currentBytes,
  lookup,
  output,
  owned,
  permitted,
  revise,
  safeName,
  scan,
  signal,
  track,
  verify,
  view,
  type ArtifactRow,
} from './artifact-library';
import type { ContextHandlers } from './types';

function list(state: MockState, input: InputOf<'artifacts.list'>) {
  const { agentId, sort, type, query = '' } = input;
  const items = owned(state, agentId)
    .map((row) => row.item)
    .filter((item) => item.state === 'present' && (!type || type === item.type))
    .filter((item) =>
      [item.title, item.summary].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
    );
  items.sort((a, b) => {
    if (sort === 'size') return b.sizeBytes - a.sizeBytes;
    if (sort === 'type') return a.type.localeCompare(b.type);
    if (sort === 'name') return a.title.localeCompare(b.title);
    return b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);
  });
  return { ...paginate(items, input, 100, 200), liveUpdates: false };
}
function ofConversation(state: MockState, input: InputOf<'artifacts.ofConversation'>) {
  const items = [...state.artifacts.values()]
    .map(({ item }) => item)
    .filter(({ state: at, origin }) => at === 'present' && origin?.id === input.conversationId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { items: items.slice(0, input.limit ?? 50), total: items.length };
}
function rename(state: MockState, row: ArtifactRow, title: string) {
  const kind = classify(title);
  if (!safeName(title) || !kind) fail('artifact.name_invalid');
  const { item } = row;
  const bytes = verify(state, row);
  const path = item.path.slice(0, item.path.lastIndexOf('/') + 1) + title;
  if (!permitted(state, item.agentId, path)) fail('artifact.path_forbidden');
  const disk = output(state, item.agentId);
  if (path !== item.path && disk.has(path)) fail('artifact.name_taken');
  disk.delete(item.path);
  disk.set(path, bytes);
  row.item = { ...item, ...kind, title, path, updatedAt: state.kernel.iso() };
  return result(row.item, signal(state, row));
}
function trash(state: MockState, ids: string[]) {
  const rows = Array.from(new Set(ids), (id) => lookup(state, id));
  const plan = rows.map((row) => ({
    row,
    bytes: row.item.state === 'present' ? verify(state, row) : undefined,
  }));
  let freedBytes = 0;
  for (const { row, bytes } of plan) {
    const { item } = row;
    row.discarded = state.kernel.now();
    if (bytes) {
      row.trash = bytes;
      output(state, item.agentId).delete(item.path);
      freedBytes += bytes.length;
    }
    row.item = { ...item, state: 'deleted', updatedAt: state.kernel.iso() };
    signal(state, row);
  }
  return result({ freedBytes }, state.kernel.head);
}
function restore(state: MockState, ids: string[]) {
  const plan = Array.from(new Set(ids), (id) => {
    const row = lookup(state, id, true),
      { item } = row;
    if (!permitted(state, item.agentId, item.path)) fail('artifact.path_forbidden');
    if (output(state, item.agentId).has(item.path)) fail('artifact.restore_conflict');
    const bytes = row.trash ?? current(row).bytes;
    if (!bytes) fail('artifact.no_version_copy');
    return { row, bytes };
  });
  const items: Artifact[] = [];
  for (const { row, bytes } of plan) {
    const { item } = row;
    output(state, item.agentId).set(item.path, bytes);
    row.item = { ...item, state: 'present', updatedAt: state.kernel.iso() };
    delete row.discarded;
    delete row.trash;
    signal(state, row);
    items.push(row.item);
  }
  return result(items, state.kernel.head);
}
function restoreVersion(state: MockState, id: string, version: number) {
  const row = lookup(state, id),
    { item } = row;
  const prior = current(row, version);
  if (!prior.bytes) fail('artifact.no_version_copy');
  const disk = output(state, item.agentId);
  if (!permitted(state, item.agentId, item.path)) fail('artifact.path_forbidden');
  if (item.state === 'present') verify(state, row);
  else if (disk.has(item.path)) fail('artifact.restore_conflict');
  disk.set(item.path, prior.bytes);
  revise(state, row, 'user', prior.contentHash, prior.bytes, prior.mime);
  return result(row.item, state.kernel.head);
}
function content(row: ArtifactRow, version?: number): ArtifactContent | null {
  const { item } = row;
  const { bytes, blobId } = current(row, version);
  if (!bytes || !blobId) return null;
  if (item.type === 'page') return { type: 'page', url: '', title: item.title, blocks: [], blobId };
  if (item.type === 'image')
    return {
      type: 'image',
      width: 0,
      height: 0,
      transparent: false,
      hue: 0,
      src: 'koda-blob://' + blobId,
    };
  const text = new TextDecoder().decode(bytes);
  if (item.type === 'markdown') return { type: 'markdown', markdown: text.slice(0, 1048576) };
  if (item.type === 'code')
    return {
      type: 'code',
      language: item.extension,
      code: text.slice(0, 524288),
      truncated: text.length > 524288,
    };
  if (item.extension === 'csv' || item.extension === 'tsv') {
    const sep = item.extension === 'csv' ? ',' : '\t';
    return {
      type: 'sheet',
      sheets: [{ name: item.title, rows: text.split(/\r?\n/, 1000).map((s) => s.split(sep, 50)) }],
    };
  }
  return null;
}
function page(state: MockState, id: string, version?: number) {
  const row = lookup(state, id);
  if (row.item.type !== 'page') fail('artifact.not_page');
  if (!current(row, version).bytes) fail('artifact.no_version_copy');
  return row.item;
}
function token() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
}
export const artifactHandlers = {
  'artifacts.list': (input, { state }) => list(state, input),
  'artifacts.ofConversation': (input, { state }) => ofConversation(state, input),
  'artifacts.get': ({ id }, { state }) => view(lookup(state, id)),
  'artifacts.content': ({ id, version }, { state }) => content(lookup(state, id), version),
  'artifacts.frameUrl': ({ id, version }, { state }) => {
    const item = page(state, id, version);
    return { url: 'koda-artifact://' + token() + '/' + encodeURIComponent(item.title) };
  },
  'artifacts.track': async ({ agentId, path }, { state, kernel }) =>
    result(await track(state, agentId, path), kernel.head),
  'artifacts.rescan': async ({ agentId }, { state, kernel }) =>
    result(await scan(state, agentId), kernel.head),
  'artifacts.open': ({ id }, { state, kernel }) => {
    verify(state, lookup(state, id));
    return result({ ok: true as const }, kernel.head);
  },
  'artifacts.reveal': ({ id }, { state, kernel }) => {
    currentBytes(state, lookup(state, id));
    return result({ ok: true as const }, kernel.head);
  },
  'artifacts.download': ({ id, version }, { state, kernel }) => {
    const row = lookup(state, id),
      v = current(row, version);
    if (!v.blobId) fail('artifact.no_version_copy');
    return result({ blobId: v.blobId, name: row.item.title, sizeBytes: v.sizeBytes }, kernel.head);
  },
  'artifacts.rename': ({ id, title }, { state }) => rename(state, lookup(state, id), title),
  'artifacts.delete': ({ ids }, { state }) => trash(state, ids),
  'artifacts.restore': ({ ids }, { state }) => restore(state, ids),
  'artifacts.restoreVersion': ({ id, version }, { state }) => restoreVersion(state, id, version),
  'frames.register': (input, { state, kernel }) => {
    if (input.kind !== 'artifact') fail('rpc.forbidden');
    page(state, input.artifactVersionId.id, input.artifactVersionId.version);
    return result({ url: 'koda-frame://' + token() + '/' }, kernel.head);
  },
} satisfies ContextHandlers;
