import * as z from 'zod';
import {
  vectorCorpora as corpora,
  vectorDefinition,
  vectorTable as table,
  type Db,
  type VectorLayout,
} from '../db';
import { KodaError } from '../kernel';
import type { Vector } from './runtime-ports';

export type Connection = Db['conn'];
export { Dimensions, SpaceId, vectorPartition as partition } from '../db';
export { corpora, table };
export function createTables(
  conn: Connection,
  id: string,
  dimensions: number,
  layout: VectorLayout = 'current',
) {
  for (const corpus of corpora) conn.exec(vectorDefinition(corpus, id, dimensions, layout));
}
export function dropTables(conn: Connection, id: string) {
  for (const corpus of corpora) conn.exec(`DROP TABLE IF EXISTS ${table(corpus, id)}`);
}
export function normalize(data: Vector, dimensions: number) {
  if (
    data.length !== dimensions ||
    !z.union([z.instanceof(Float32Array), z.array(z.number())]).safeParse(data).success
  )
    throw new KodaError('embedding.unavailable');
  const vector = Float32Array.from(data);
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  if (!Number.isFinite(norm) || !norm) throw new KodaError('embedding.unavailable');
  return vector.map((x) => x / norm);
}
