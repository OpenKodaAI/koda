import type { EmbeddingSpaceInfo, EmbeddingStatus } from '@koda/contracts/entities/memory';
import { KodaError } from '@koda/contracts/errors';
import type { InputOf } from '../../procedures';
import { fail, result } from '../kernel';
import type { MockState } from '../state';
import type { ContextHandlers } from './types';

// L11 `5.9. The local manifest is simulated without a fetch or a native runtime.
const local = {
  model: 'intfloat/multilingual-e5-small@q8',
  modelRevision: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
  dimensions: 384,
};
const asset = (bytes: number) => ({ bytes, received: 0, ready: false, downloading: false });
export function emptyEmbeddings(): EmbeddingStatus {
  return {
    assets: { e5: asset(135392183), ocr: asset(6095844) },
    download: 'not-asked',
    active: null,
    building: null,
    mode: 'text-only',
  };
}
function download(state: MockState, name: 'e5' | 'ocr') {
  const row = state.embeddings.assets?.[name];
  if (!row) fail('embedding.unavailable');
  row.received = row.bytes;
  row.ready = true;
  if (name === 'e5') state.embeddings.download = 'accepted';
}

type Choice = InputOf<'memory.setEmbeddingModel'>;
function provider(
  state: MockState,
  { model, providerId, confirmEstimate }: Extract<Choice, { kind: 'provider' }>,
) {
  const selected = state.providers
    .modelsOf(providerId)
    .find(
      (r) => r.enabled && r.available && r.profile.kind === 'embedding' && r.profile.slug === model,
    );
  const dimensions = selected?.profile.embedding?.dimensions;
  if (!dimensions || dimensions < 128 || dimensions > 3072) fail('embedding.model_unsupported');
  let tokens = 0;
  for (const row of state.memories.values())
    if (row.status === 'active') tokens += Math.ceil((row.title.length + row.content.length) / 4);
  if (tokens > 1_000_000 && !confirmEstimate)
    throw new KodaError('embedding.confirm_required', { params: { tokens, costMicro: 'unknown' } });
  return { model, providerId, modelRevision: model, dimensions };
}

function activate(state: MockState, space: EmbeddingSpaceInfo | null) {
  const status = state.embeddings;
  status.active = space;
  status.building = null;
  status.mode = space ? 'hybrid' : 'text-only';
  delete status.paused;
  return state.kernel.change('memory', null, 'invalidate');
}
function select(state: MockState, input: Exclude<Choice, { kind: 'none' }>) {
  const { active, download } = state.embeddings;
  if (input.kind === 'local' && download !== 'accepted') fail('model.unavailable');
  const profile = input.kind === 'local' ? local : provider(state, input);
  const id =
    active?.kind === input.kind &&
    active.model === profile.model &&
    (input.kind === 'local' || active.providerId === input.providerId)
      ? active.id
      : state.kernel.newId('ems');
  const next: EmbeddingSpaceInfo = { id, kind: input.kind, state: 'active', download, ...profile };
  return result(next, activate(state, next));
}

export const embeddingHandlers = {
  'memory.embeddingStatus': (_, { state }) => state.embeddings,
  'memory.acceptModelDownload': (_, { state }) => {
    download(state, 'e5');
    return select(state, { kind: 'local' });
  },
  'memory.setEmbeddingModel': (input, { state }) => {
    if (input.kind !== 'none') return select(state, input);
    if (state.embeddings.download !== 'accepted') state.embeddings.download = 'declined';
    return result(null, activate(state, null));
  },
  'memory.resumeEmbedding': ({ expectedSpaceId }, { state }) => {
    const build = state.embeddings.building;
    if (!build?.paused || (expectedSpaceId !== undefined && expectedSpaceId !== build.id))
      fail('embedding.nothing_paused');
    const { paused: _paused, progress: _progress, ...space } = build;
    const next: EmbeddingSpaceInfo = { ...space, state: 'active' };
    return result(next, activate(state, next));
  },
  'knowledge.acceptOcrDownload': (_, { state, kernel }) => {
    download(state, 'ocr');
    return result({ ok: true as const }, kernel.change('memory', null, 'invalidate'));
  },
} satisfies ContextHandlers;
