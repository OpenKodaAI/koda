import type { Artifact, ArtifactType, ArtifactVersion } from '@koda/contracts/entities/artifacts';
import { sha256 } from '../../binary';
import { fail } from '../kernel';
import type { MockState } from '../state';
import { sniff } from './uploads';

type Version = ArtifactVersion & { bytes?: Uint8Array; mime: string };
export type ArtifactRow = {
  item: Artifact;
  versions: Version[];
  discarded?: number;
  trash?: Uint8Array;
};
const groups: Record<ArtifactType, string> = {
  sheet: 'xlsx xlsm xls csv tsv ods gsheet',
  pdf: 'pdf',
  document: 'docx odt rtf gdoc',
  markdown: 'md markdown mdx',
  slides: 'pptx odp gslides',
  code: 'ts tsx js jsx mjs cjs py rb go rs java kt swift c h cpp cs php sh ps1 sql json yaml yml toml xml css scss txt',
  page: 'html htm',
  image: 'png jpg jpeg gif webp avif svg heic',
  chart: 'chart.json',
};
const kinds: Record<ArtifactType, Artifact['kind']> = {
  document: 'document',
  pdf: 'document',
  sheet: 'sheet',
  code: 'code',
  slides: 'slides',
  page: 'page',
  image: 'image',
  chart: 'image',
  markdown: 'document',
};
export function classify(title: string) {
  const name = title.toLowerCase();
  const extension = name.endsWith('.chart.json') ? 'chart.json' : name.split('.').at(-1)!;
  const type = (Object.keys(groups) as ArtifactType[]).find((k) =>
    groups[k].split(' ').includes(extension),
  );
  if (!type) return;
  const source: Artifact['source'] = /^(docx|pptx|xlsx|xlsm|xls)$/.test(extension)
    ? 'microsoft'
    : /^(gsheet|gdoc|gslides)$/.test(extension)
      ? 'google'
      : 'plain';
  return { type, kind: kinds[type], extension, source };
}
export const safeName = (title: string) =>
  !!title &&
  new TextEncoder().encode(title).length <= 255 &&
  !/[\p{Cc}<>:"/\\|?*]/u.test(title) &&
  !/[. ]$/.test(title);
export function permitted(state: MockState, agentId: string, path: string) {
  const root = state.agent(agentId).storage.outputDir.replace(/[\\/]+$/, '');
  if (!root || !path.startsWith(root + '/')) return false;
  return path
    .slice(root.length + 1)
    .split('/')
    .every(
      (name) => safeName(name) && !name.startsWith('.') && !['node_modules', 'dist'].includes(name),
    );
}
export function output(state: MockState, agentId: string) {
  const disk = state.files.outputs.get(agentId) ?? new Map<string, Uint8Array>();
  state.files.outputs.set(agentId, disk);
  return disk;
}
export function lookup(state: MockState, id: string, deleted = false) {
  const row = state.artifacts.get(id);
  if (!row || deleted !== (row.item.state === 'deleted')) fail('artifact.not_found');
  return row;
}
export function current(row: ArtifactRow, version = row.item.currentVersion) {
  const v = row.versions.find((v) => v.version === version);
  if (!v) fail('artifact.no_version_copy');
  return v;
}
export function view({ item, versions }: ArtifactRow) {
  return { ...item, versions: versions.map(({ bytes: _bytes, mime: _mime, ...v }) => v) };
}
export function currentBytes(state: MockState, row: ArtifactRow) {
  const { agentId, path } = row.item;
  if (!permitted(state, agentId, path)) fail('artifact.path_forbidden');
  const bytes = output(state, agentId).get(path);
  if (!bytes || row.item.state !== 'present') fail('artifact.missing');
  return bytes;
}
export function verify(state: MockState, row: ArtifactRow) {
  const bytes = currentBytes(state, row);
  const known = current(row).bytes;
  if (!known || known !== bytes) fail('artifact.restore_conflict');
  return bytes;
}
export function signal(state: MockState, row: ArtifactRow) {
  state.artifacts.set(row.item.id, row);
  return state.kernel.change('artifacts', row.item.agentId, 'invalidate');
}
function retain(state: MockState, row: ArtifactRow, version: Version) {
  const { item, versions } = row;
  if (version.bytes && version.blobId)
    state.files.store(
      { name: item.title, bytes: version.bytes, blobId: version.blobId, mime: version.mime },
      item.id + ':' + version.version,
    );
  versions.unshift(version);
  if (versions.length > 20) {
    const old = versions.pop()!;
    state.files.release(item.id + ':' + old.version);
  }
}
export function owned(state: MockState, agentId: string) {
  state.agent(agentId);
  return Array.from(state.artifacts.values()).filter(
    (r) => r.item.agentId === agentId && r.item.state !== 'deleted',
  );
}
export function revise(
  state: MockState,
  row: ArtifactRow,
  author: ArtifactVersion['author'],
  contentHash: string,
  bytes: Uint8Array,
  mime: string,
) {
  store(state, row, author, contentHash, bytes, mime);
  signal(state, row);
}
/** `revise` without the event, for what was there before the mock Core started. */
export function store(
  state: MockState,
  row: ArtifactRow,
  author: ArtifactVersion['author'],
  contentHash: string,
  bytes: Uint8Array,
  mime: string,
) {
  const item = row.item;
  item.currentVersion++;
  item.updatedAt = state.kernel.iso();
  item.sizeBytes = bytes.length;
  item.state = 'present';
  const copy = bytes.length <= 50_000_000;
  retain(state, row, {
    version: item.currentVersion,
    author,
    createdAt: item.updatedAt,
    sizeBytes: bytes.length,
    contentHash,
    blobId: copy ? 'blb_' + contentHash : null,
    bytes: copy ? bytes : undefined,
    mime,
  });
}
export async function track(state: MockState, agentId: string, path: string) {
  if (!permitted(state, agentId, path)) fail('artifact.path_forbidden');
  const title = path.split('/').at(-1)!;
  const type = classify(title);
  if (!type) fail('artifact.path_forbidden');
  const disk = output(state, agentId);
  const bytes = disk.get(path);
  if (!bytes) fail('artifact.missing');
  const { mime, flags } = sniff(bytes, title);
  if (flags.extension_mismatch) fail('artifact.path_forbidden');
  const contentHash = await sha256(bytes);
  if (bytes !== disk.get(path)) fail('db.conflict');
  const previous = owned(state, agentId).find((r) => r.item.path === path);
  const now = state.kernel.iso();
  const row: ArtifactRow = previous ?? {
    item: {
      ...type,
      id: state.kernel.newId('art'),
      title,
      agentId: state.agent(agentId).id,
      summary: '',
      createdAt: now,
      updatedAt: now,
      sizeBytes: bytes.length,
      path,
      currentVersion: 0,
      state: 'present',
    },
    versions: [],
  };
  if (previous && current(previous).contentHash === contentHash) {
    current(previous).bytes = bytes;
    if (previous.item.state === 'missing') {
      previous.item.state = 'present';
      signal(state, previous);
    }
  } else revise(state, row, 'external', contentHash, bytes, mime);
  return row.item;
}
export async function scan(state: MockState, agentId: string) {
  const disk = output(state, agentId);
  const prior = owned(state, agentId);
  const counts = { added: 0, changed: 0, missing: 0 };
  for (const row of prior)
    if (row.item.state === 'present' && !disk.has(row.item.path)) {
      row.item.state = 'missing';
      signal(state, row);
      counts.missing++;
    }
  for (const path of disk.keys()) {
    if (!permitted(state, agentId, path) || !classify(path)) continue;
    const version = prior.find((r) => r.item.path === path)?.item.currentVersion;
    const next = await track(state, agentId, path);
    if (!version) counts.added++;
    else if (next.currentVersion !== version) counts.changed++;
  }
  return counts;
}
