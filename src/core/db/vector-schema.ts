import { EmbeddingSpaceInfoSchema } from '@koda/contracts/entities/memory';

export const vectorCorpora = ['memory', 'knowledge'] as const;
export type VectorCorpus = (typeof vectorCorpora)[number];
export type VectorLayout = 'legacy' | 'current';
export const SpaceId = EmbeddingSpaceInfoSchema.shape.id;
export const Dimensions = EmbeddingSpaceInfoSchema.shape.dimensions;

export function vectorTable(corpus: VectorCorpus, id: string) {
  return (corpus === 'memory' ? 'vec_memory_' : 'vec_chunks_') + SpaceId.parse(id);
}

export function vectorPartition(corpus: VectorCorpus) {
  return corpus === 'memory' ? 'agent_key' : 'agent_id';
}

// Bound the first per-agent E5 allocation to 288 KiB of vector payload.
// Existing indexes retain the block size in their own CREATE statement.
const KNOWLEDGE_BLOCK_SIZE = 192;
export function vectorDefinition(
  corpus: VectorCorpus,
  id: string,
  dimensions: number,
  layout: VectorLayout,
) {
  const block =
    corpus === 'knowledge' && layout === 'current' ? ',chunk_size=' + KNOWLEDGE_BLOCK_SIZE : '';
  return `CREATE VIRTUAL TABLE ${vectorTable(corpus, id)} USING vec0(
   ${vectorPartition(corpus)} text partition key, embedding float[${Dimensions.parse(dimensions)}] distance_metric=cosine${block})`;
}
