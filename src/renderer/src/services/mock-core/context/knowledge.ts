import { mediaReadingPatch } from '@koda/contracts/context-data-meta';
import type { KnowledgeItem } from '@koda/contracts/entities/knowledge';
import type { InputOf, OutputOf } from '../../procedures';
import { paginate } from '../handlers/lists';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import type { MockState } from '../state';
import {
  addItem,
  indexItem,
  makeItem,
  mediaReading,
  removeKnowledge,
  saveItem,
  selectedFiles,
  type KnowledgeRow,
} from './library';
import type { ContextHandlers } from './types';

function addFiles(state: MockState, { agentId, uploads, ...input }: InputOf<'knowledge.addFiles'>) {
  state.agent(agentId);
  const owned = state.knowledge.owned(agentId);
  const media = mediaReading(state, agentId, input);
  const staged = new Map<string, KnowledgeRow>();
  const skipped: OutputOf<'knowledge.addFiles'>['value']['skipped'] = [];
  for (const ref of uploads) {
    const file = state.files.receipt(ref.uploadId);
    if (file.blobId !== ref.blobId || staged.has(ref.uploadId)) fail('upload.not_found');
    const existing = [...owned, ...staged.values()].find((r) => r.blobId === file.blobId);
    if (existing) {
      skipped.push({
        uploadId: file.uploadId,
        existingId: existing.item.id,
        code: 'knowledge.duplicate',
      });
      continue;
    }
    checkMedia(file.mime, media);
    const bytes = state.files.blob(file.blobId).bytes;
    const row = makeItem(
      state,
      agentId,
      { kind: 'file', origin: 'upload', name: file.name, location: file.name },
      [{ name: file.name, bytes }],
      media,
    );
    row.blobId = file.blobId;
    staged.set(file.uploadId, row);
  }
  if (staged.size + owned.length > 200) fail('knowledge.limit_reached');
  const items: KnowledgeItem[] = [];
  for (const [uploadId, row] of staged) {
    state.files.claim(uploadId, row.item.id);
    indexItem(state, row);
    items.push(row.item);
  }
  return result({ items, skipped }, state.kernel.change('knowledge', agentId, 'invalidate'));
}
export function checkMedia(mime: string, media: ReturnType<typeof mediaReading>) {
  if (
    (mime.startsWith('image/') && media.readImages === 'off') ||
    (/^(audio|video)\//.test(mime) && !media.transcribeMedia)
  )
    fail('knowledge.needs_reading');
  if (
    !/^(text\/|application\/(zip|x-tar|pdf|json|xml|toml|yaml)$|image\/(png|jpeg|webp|tiff|heic|heif)$|audio\/|video\/)/.test(
      mime,
    )
  )
    fail('knowledge.unsupported_type');
}
export function parseUrl(raw: string, repo: boolean) {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (
    !url ||
    !url.hostname ||
    url.username ||
    url.password ||
    !(repo ? /^https:$/ : /^https?:$/).test(url.protocol)
  )
    fail(repo ? 'knowledge.repo_scheme' : 'knowledge.invalid_url');
  url.hash = '';
  return url;
}
function address(state: MockState, agentId: string, raw: string, repo: boolean) {
  const url = parseUrl(raw, repo);
  const name = url.pathname.split('/').at(-1) || url.hostname;
  const row = makeItem(
    state,
    agentId,
    { kind: repo ? 'repo' : 'link', origin: repo ? 'git' : 'url', name, location: url.href },
    state.knowledge.addresses.get(url.href) ?? [],
  );
  return addItem(state, row);
}

function folder(ctx: MockContext, agentId: string, grant: string, include?: string[]) {
  return addItem(ctx.state, folderRow(ctx, agentId, grant, include));
}
export function folderRow(ctx: MockContext, agentId: string, grant: string, include?: string[]) {
  const target = ctx.state.files.take(grant, ctx.clientId);
  if (!('files' in target)) fail('path.grant_invalid');
  const files = target.files.filter(
    (f) => !/(^|\/)\.\.(\/|$)|^\//.test(f.name) && (!include?.length || include.includes(f.name)),
  );
  return makeItem(
    ctx.state,
    agentId,
    {
      kind: include ? 'folder' : 'repo',
      origin: include ? 'local-folder' : 'git',
      name: target.name,
      location: target.name,
    },
    files,
  );
}

function requireDecision(item: KnowledgeItem, estimateId?: string) {
  if (!estimateId || item.paused?.estimateId !== estimateId) fail('knowledge.not_paused');
}

function refresh(
  state: MockState,
  id: string,
  action: 'resume' | 'sync' | 'retry',
  estimateId?: string,
) {
  const row = state.knowledge.get(id);
  if (action === 'retry' && row.item.status !== 'failed') fail('knowledge.not_failed');
  if (action === 'resume') requireDecision(row.item, estimateId);
  if (action === 'sync' && row.item.status !== 'indexed') fail('knowledge.busy');
  if (row.item.needs) fail('integrations.not_connected');
  const files = state.knowledge.addresses.get(row.item.location);
  if (files && ['url', 'git'].includes(row.item.origin)) row.files = files;
  if (row.item.status === 'indexed' && row.item.kind === 'file') {
    row.item.lastSyncedAt = state.kernel.iso();
    return saveItem(state, row);
  }
  return indexItem(state, row);
}
function detail(row: KnowledgeRow) {
  const { item, docs } = row;
  const nextSyncAt =
    item.kind === 'file' || item.paused
      ? null
      : new Date(Date.parse(item.lastSyncedAt ?? item.addedAt) + 86_400_000).toISOString();
  return {
    ...item,
    docs: paginate(docs, {}, 200, 200),
    skipped: item.skippedCount ?? 0,
    warnings: item.warnings ?? [],
    nextSyncAt,
    ...(row.selection ? { selection: row.selection } : {}),
    ...(row.accountId ? { accountId: row.accountId } : {}),
  };
}
/** The same picks in any order: an item without an account is connected again by them. */
const pickKey = (picks: KnowledgeRow['selection'] = []) =>
  JSON.stringify(picks.map((pick) => pick.externalId).sort());

export const knowledgeHandlers = {
  'knowledge.list': ({ agentId }, { state }) => {
    state.agent(agentId);
    return state.knowledge.owned(agentId).map((r) => r.item);
  },
  'knowledge.get': ({ id }, { state }) => detail(state.knowledge.get(id)),
  'knowledge.docs': ({ tainted, ...input }, { state }) =>
    paginate(
      state.knowledge.get(input.id).docs.filter((doc) => !tainted || doc.tainted),
      input,
      200,
      200,
    ),
  'knowledge.chunk': ({ itemId, chunk }, { state }) =>
    state.knowledge.get(itemId).chunks.get(chunk) ?? fail('knowledge.not_found'),
  'knowledge.addFiles': (input, { state }) => addFiles(state, input),
  'knowledge.addLink': ({ agentId, url }, { state }) => address(state, agentId, url, false),
  'knowledge.addFolder': ({ agentId, grant, include }, ctx) =>
    folder(ctx, agentId, grant, include ?? []),
  'knowledge.addRepo': ({ agentId, source, ref }, ctx) => {
    if (ref && /(^-|\.\.|[~^:?*[\\\s])/u.test(ref)) fail('knowledge.repo_invalid');
    return 'url' in source
      ? address(ctx.state, agentId, source.url, true)
      : folder(ctx, agentId, source.grant);
  },
  'knowledge.sources': (_, { state }) => state.knowledge.sources(),
  'knowledge.sourceBrowse': ({ accountId, brand, parentId }, { state }) => {
    const source = state.knowledge.account(brand, accountId);
    return {
      entries: source.entries
        .filter((e) => parentId === e.parentId)
        .map(({ parentId: _parent, file: _file, ...entry }) => entry),
    };
  },
  'knowledge.connect': ({ agentId, brand, accountId, selection }, { state }) => {
    const files = selectedFiles(state, brand, accountId, selection);
    const key = pickKey(selection);
    const detached = state.knowledge
      .owned(agentId)
      .find((r) => r.item.source?.brand === brand && !r.accountId && pickKey(r.selection) === key);
    if (detached) {
      Object.assign(detached, { accountId, selection, files });
      return indexItem(state, detached);
    }
    const row = makeItem(
      state,
      agentId,
      {
        kind: 'folder',
        origin: 'connector',
        name: selection[0]!.name,
        location: brand + '/' + selection[0]!.externalId,
        source: { brand, itemCount: files.length, sync: 'daily' },
      },
      files,
    );
    row.accountId = accountId as KnowledgeRow['accountId'];
    row.selection = selection;
    return addItem(state, row);
  },
  'knowledge.updateSelection': ({ id, selection }, { state }) => {
    const row = state.knowledge.get(id);
    if (!row.item.source || !row.accountId) fail('integrations.not_connected');
    row.files = selectedFiles(state, row.item.source.brand, row.accountId, selection);
    row.item.source.itemCount = row.files.length;
    row.selection = selection;
    return indexItem(state, row);
  },
  'knowledge.retry': ({ id }, { state }) => refresh(state, id, 'retry'),
  'knowledge.resume': ({ id, estimateId }, { state }) => refresh(state, id, 'resume', estimateId),
  'knowledge.syncNow': ({ id }, { state }) => refresh(state, id, 'sync'),
  'knowledge.setMediaReading': (input, { state }) => {
    const row = state.knowledge.get(input.id);
    const next = mediaReading(state, row.item.agentId, input, row.item);
    if (!input.reread && !mediaReadingPatch(row.item, next))
      return result(row.item, state.kernel.head);
    Object.assign(row.item, next);
    return indexItem(state, row);
  },
  'knowledge.setUntrusted': ({ id, untrusted }, { state }) => {
    const row = state.knowledge.get(id);
    row.item.untrusted = untrusted || ['url', 'git', 'connector'].includes(row.item.origin);
    return saveItem(state, row);
  },
  'knowledge.setHostCopy': ({ id, enabled }, { state }) => {
    const row = state.knowledge.get(id);
    row.item.hostCopy = enabled;
    return saveItem(state, row);
  },
  'knowledge.remove': ({ ids }, { state, kernel }) => {
    const rows = Array.from(new Set(ids), (id) => state.knowledge.get(id));
    removeKnowledge(state, rows);
    return result({ ok: true as const }, kernel.head);
  },
} satisfies ContextHandlers;
