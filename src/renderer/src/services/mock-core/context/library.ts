import { requestedPaidReaders } from '@koda/contracts/context-data-meta';
import type {
  KnowledgeBrand,
  KnowledgeDocument,
  KnowledgeItem,
  KnowledgeSource,
} from '@koda/contracts/entities/knowledge';
import { KodaError } from '@koda/contracts/errors';
import type { InputOf, OutputOf } from '../../procedures';
import type { MockFile } from './files';
import { transcriptionRoute } from './voice';
import type { MockState } from '../state';
import { fail, result } from '../kernel';
type Chunk = OutputOf<'knowledge.chunk'>;
type Entry = OutputOf<'knowledge.sourceBrowse'>['entries'][number];
type Reading = Pick<KnowledgeItem, 'readImages' | 'ocrModelId' | 'transcribeMedia'>;
export type Origin = Pick<KnowledgeItem, 'kind' | 'origin' | 'name' | 'location' | 'source'>;
export type KnowledgeRow = {
  item: KnowledgeItem;
  docs: KnowledgeDocument[];
  chunks: Map<number, Chunk>;
  files: MockFile[];
  blobId?: string;
  accountId?: OutputOf<'knowledge.get'>['accountId'];
  selection?: OutputOf<'knowledge.get'>['selection'];
};
const brands: KnowledgeBrand[] = [
  'google-drive',
  'dropbox',
  'notion',
  'confluence',
  'github',
  'onedrive',
  'sharepoint',
  'gitlab',
  'bitbucket',
];
export class MockKnowledge {
  readonly rows = new Map<string, KnowledgeRow>();
  readonly addresses = new Map<string, MockFile[]>();
  /** Paths of files that an agent wrote after content from outside (L09 §5.15). */
  readonly marks = new Set<string>();
  readonly accounts = new Map<
    `acc_${string}`,
    { brand: KnowledgeBrand; entries: (Entry & { parentId?: string; file?: MockFile })[] }
  >();
  nextChunk = 1;
  private nextDecision = 1;
  freshDecision(previous?: string) {
    const issue = () => (this.nextDecision++).toString(16).padStart(64, '0');
    const id = issue();
    return id === previous ? issue() : id;
  }
  sources(): KnowledgeSource[] {
    return brands.map((brand) => {
      const accountIds = Array.from(this.accounts)
        .filter(([, a]) => a.brand === brand)
        .map(([id]) => id);
      const mode = brand === 'notion' || brand === 'confluence' ? 'mcp' : 'native';
      const needs =
        brand === 'onedrive' || brand === 'sharepoint'
          ? ('byo-app' as const)
          : ('connect' as const);
      return {
        brand,
        mode,
        accountIds,
        connected: !!accountIds.length,
        ...(accountIds.length ? {} : { needs }),
      };
    });
  }
  account(brand: KnowledgeBrand, accountId: string) {
    const source = this.sources().find((s) => s.brand === brand);
    if (!source?.connected)
      throw new KodaError('knowledge.source_unavailable', {
        params: { needs: source?.needs ?? 'connect' },
      });
    const account = Array.from(this.accounts.entries()).find(
      ([id, a]) => id === accountId && a.brand === brand,
    )?.[1];
    if (!account) fail('integrations.not_connected');
    return account;
  }
  owned(agentId: string) {
    return Array.from(this.rows.values()).filter((row) => row.item.agentId === agentId);
  }
  get(id: string) {
    const row = this.rows.get(id);
    if (!row) fail('knowledge.not_found');
    return row;
  }
}

export function stageKnowledgeCopy(state: MockState, from: string, to: KnowledgeItem['agentId']) {
  const copies = state.knowledge.owned(from).map(({ files, ...source }) => {
    const row: KnowledgeRow = { ...structuredClone(source), files: files.slice() };
    const { item } = row;
    item.id = state.kernel.newId('kno');
    item.agentId = to;
    item.addedAt = state.kernel.iso();
    item.hostCopy = false;
    if (item.paused) item.paused.estimateId = state.knowledge.freshDecision(item.paused.estimateId);
    row.chunks = new Map(
      Array.from(row.chunks.values(), (chunk) => [state.knowledge.nextChunk++, chunk]),
    );
    const blob = row.blobId ? state.files.blob(row.blobId) : undefined;
    return { row, blob };
  });
  return () => {
    for (const { row, blob } of copies) {
      if (blob) state.files.store(blob, row.item.id);
      state.knowledge.rows.set(row.item.id, row);
    }
    if (copies.length) state.kernel.change('knowledge', to, 'invalidate');
  };
}

export function removeKnowledge(state: MockState, rows: readonly KnowledgeRow[]) {
  for (const { item } of rows) {
    state.knowledge.rows.delete(item.id);
    state.files.release(item.id);
    state.kernel.change('knowledge', item.agentId, 'invalidate');
  }
}

export function mediaReading(
  state: MockState,
  agentId: string,
  input: Partial<Reading> & { reread?: true | undefined },
  prior?: Reading,
): Reading {
  const readImages = input.readImages ?? prior?.readImages ?? 'off';
  const ocrModelId = readImages === 'model' ? (input.ocrModelId ?? prior?.ocrModelId) : undefined;
  const transcribeMedia = input.transcribeMedia ?? prior?.transcribeMedia ?? false;
  const requested = requestedPaidReaders(input);
  verifyReading(state, agentId, {
    readImages: requested.vision ? readImages : 'off',
    transcribeMedia: requested.voice && transcribeMedia,
    ocrModelId,
  });
  return { readImages, transcribeMedia, ocrModelId };
}
function verifyReading(
  state: MockState,
  agentId: string,
  { readImages, ocrModelId, transcribeMedia }: Reading,
) {
  if (
    readImages === 'model' &&
    !state.providers.models.some(
      (m) => m.id === ocrModelId && m.enabled && m.available && m.profile.input.includes('image'),
    )
  )
    fail('knowledge.ocr_model_invalid');
  if (transcribeMedia && !transcriptionRoute(state, agentId)) fail('voice.unavailable');
}

export function makeItem(
  state: MockState,
  agentId: string,
  source: Origin,
  files: MockFile[],
  media: Reading = mediaReading(state, agentId, {}),
): KnowledgeRow {
  const agent = state.agent(agentId);
  const external = ['url', 'git', 'connector'].includes(source.origin);
  const item: KnowledgeItem = {
    ...source,
    name: source.name.slice(0, 200),
    ...media,
    id: state.kernel.newId('kno'),
    agentId: agent.id,
    status: 'indexing',
    addedAt: state.kernel.iso(),
    untrusted: external,
    hostCopy: false,
    taintedFiles: 0,
    sizeBytes: files.reduce((n, f) => n + f.bytes.length, 0),
  };
  return { item, files, docs: [], chunks: new Map() };
}
function decode(file: MockFile) {
  try {
    if (file.bytes.includes(0)) return '';
    return new TextDecoder('utf-8', { fatal: true }).decode(file.bytes).trim();
  } catch {
    return '';
  }
}
function addDoc(state: MockState, row: KnowledgeRow, file: MockFile) {
  const text = decode(file),
    title = file.name.slice(0, 4096);
  // Only a mark of the file counts here; an item that is untrusted as a whole says so itself.
  const path = `${row.item.location}/${title}`;
  const tainted = state.knowledge.marks.has(path);
  const doc: KnowledgeDocument = {
    externalId: title,
    title,
    status: text ? 'indexed' : 'skipped',
    skipReason: text ? null : 'knowledge.empty',
    sizeBytes: file.bytes.length,
    tainted,
    ...(tainted ? { markedPath: path } : {}),
  };
  row.docs.push(doc);
  for (let start = 0; start < text.length; start += 2048) {
    const part = text.slice(start, start + 2048);
    const heading = /^#{1,6} (.+)$/m.exec(part)?.[1];
    row.chunks.set(state.knowledge.nextChunk++, {
      title,
      headingPath: heading ? [heading] : [],
      text: part,
      ...(row.item.kind === 'link' ? { url: row.item.location } : {}),
    });
  }
}
export function indexItem(state: MockState, row: KnowledgeRow) {
  const item = row.item;
  row.docs = [];
  row.chunks.clear();
  if (item.paused) delete item.warnings;
  delete item.paused;
  delete item.error;
  for (const file of row.files) addDoc(state, row, file);
  item.skippedCount = row.docs.filter((d) => d.status === 'skipped').length;
  item.taintedFiles = row.docs.filter((d) => d.status === 'indexed' && d.tainted).length;
  item.status = row.chunks.size ? 'indexed' : 'failed';
  if (item.status === 'failed')
    item.error = { key: row.files.length ? 'knowledge.empty' : 'knowledge.location_missing' };
  else item.lastSyncedAt = state.kernel.iso();
  return saveItem(state, row);
}
export function saveItem(state: MockState, row: KnowledgeRow) {
  state.knowledge.rows.set(row.item.id, row);
  return result(row.item, state.kernel.change('knowledge', row.item.agentId, 'invalidate'));
}
export function addItem(state: MockState, row: KnowledgeRow) {
  const owned = state.knowledge.owned(row.item.agentId);
  if (owned.length >= 200) fail('knowledge.limit_reached');
  if (owned.some((r) => r.item.origin === row.item.origin && r.item.location === row.item.location))
    fail('knowledge.duplicate');
  return indexItem(state, row);
}
export function selectedFiles(
  state: MockState,
  brand: KnowledgeBrand,
  accountId: string,
  selection: InputOf<'knowledge.connect'>['selection'],
) {
  const { entries } = state.knowledge.account(brand, accountId);
  return entries
    .filter((entry) =>
      selection.some((p) => p.externalId === entry.externalId || p.externalId === entry.parentId),
    )
    .flatMap((entry) => (entry.file ? [entry.file] : []));
}
