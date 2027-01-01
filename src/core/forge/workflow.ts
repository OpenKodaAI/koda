import * as z from 'zod';
import { parseDocument } from 'yaml';
import type { PipelineView } from '@koda/contracts/entities/forge';
import { digest, scope, fail, parse, row, text } from './protocol';
import { Client } from './client';
import { savePipeline } from './cache';
type Jobs = PipelineView['stages'][number]['jobs'];
const schema = z.object({
  jobs: z.record(
    z.string(),
    z.object({
      name: z.string().optional(),
      needs: z.union([z.array(z.string()).max(1000), z.string()]).optional(),
      strategy: z.object({ matrix: z.unknown() }).optional(),
    }),
  ),
});
/** An alias without its anchor, and too many of them, show only here. */
function plain(doc: ReturnType<typeof parseDocument>): unknown {
  try {
    return doc.toJS({ maxAliasCount: 100 });
  } catch {
    return fail();
  }
}
export function stages(yaml: string, jobs: Jobs) {
  if (Buffer.byteLength(yaml) > 524288) fail();
  const doc = parseDocument(yaml, {
    schema: 'core',
    customTags: [],
    strict: true,
    uniqueKeys: true,
  });
  if (doc.errors.length || doc.warnings.length) fail();
  const value = plain(doc);
  const seen = new Set<object>();
  function bounded(v: unknown, depth: number) {
    if (depth > 64) fail();
    if (!v || typeof v !== 'object') return;
    if (seen.has(v)) fail();
    seen.add(v);
    for (const child of Object.values(v)) bounded(child, depth + 1);
    seen.delete(v);
  }
  bounded(value, 0);
  const defs = new Map(Object.entries(parse(schema, value).jobs));
  if (defs.size > 1000 || !defs.size) fail();
  const layers = new Map<string, number>();
  function level(k: string): number {
    const known = layers.get(k);
    if (known === -1) fail();
    if (known !== undefined) return known;
    const job = defs.get(k) ?? fail();
    layers.set(k, -1);
    const n = job.needs;
    const result = n ? 1 + Math.max(-1, ...(Array.isArray(n) ? n : [n]).map(level)) : 0;
    layers.set(k, result);
    return result;
  }
  for (const key of defs.keys()) level(key);
  const byLayer = new Map<number, { name: string; jobs: Jobs }>();
  const other: Jobs = [];
  for (const job of jobs) {
    const matches = [...defs].filter(([key, v]) => {
      const name = v.name ?? key;
      return (
        job.name === name ||
        job.name.startsWith(name + ' / ') ||
        (!!v.strategy && job.name.startsWith(name + ' ('))
      );
    });
    const key = matches.length === 1 ? matches[0]?.[0] : undefined;
    if (!key) {
      other.push(job);
      continue;
    }
    const i = level(key);
    const stage = byLayer.get(i) ?? { name: key, jobs: [] };
    stage.jobs.push(job);
    if (stage.jobs.length > 1) stage.name = 'Stage ' + (i + 1);
    byLayer.set(i, stage);
  }
  if (other.length > jobs.length * 0.2) fail();
  const result = [...byLayer].sort(([a], [b]) => a - b).map(([, s]) => s);
  if (other.length) result.push({ name: 'Other', jobs: other });
  return result;
}
export function workflowPath(path: unknown): path is string {
  return typeof path === 'string' && /^\.github\/workflows\/[-.\w]+\.ya?ml$/.test(path);
}
export async function workflow(c: Client, path: string, sha: string, jobs: Jobs) {
  if (!workflowPath(path) || c.pool.low(c.t)) fail();
  const data = row(await c.get('/contents/' + path + '?ref=' + sha));
  if (data.encoding !== 'base64' || data.path !== path || text(data.content).length > 720000)
    fail();
  return stages(Buffer.from(text(data.content), 'base64').toString('utf8'), jobs);
}

export function enrich(c: Client, path: string, p: PipelineView, attempt: string) {
  const cache = c.pool.inferred;
  const key = digest(scope(c.t), path, p.commitSha, p.id, attempt, p.stages);
  const entry = cache.get(key);
  if (entry) {
    p.stages = entry;
    p.stagesInferred = true;
    return;
  }
  if (entry === null) return;
  const background = new Client(c.pool, c.t.repoId);
  if (scope(background.t) !== scope(c.t)) return;
  if (cache.size >= 100) cache.clear();
  cache.set(key, null);
  const jobs = p.stages.flatMap((s) => s.jobs);
  c.pool.background(
    workflow(background, path, p.commitSha, jobs)
      .then((stages) => {
        background.check();
        cache.set(key, stages);
        const latest = c.d.db.conn
          .prepare(
            "select payload_json from forge_objects where repo_id=? and kind='pipeline' and key=?",
          )
          .pluck()
          .get(p.repoId, scope(c.t) + ':' + p.id);
        if (latest === JSON.stringify({ ...p, attempt }))
          savePipeline(background, { ...p, stages, stagesInferred: true }, attempt);
      })
      .catch(() => cache.delete(key))
      .then(() => {}),
  );
}
