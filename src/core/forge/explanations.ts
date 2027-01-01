import type { Client } from './client';
import { digest, scope } from './protocol';
import type { WriteTx } from '../db';

/** The public pipeline id is stable across attempts and account changes. */
export function attemptKey(c: Client, pipeline: string, attempt: unknown) {
  return digest(scope(c.t), pipeline, attempt);
}
function marker(c: Client, id: string) {
  const attempt = c.d.db.conn
    .prepare(
      "select json_extract(payload_json,'$.attempt') from forge_objects where repo_id=? and kind='pipeline' and key=?",
    )
    .pluck()
    .get(c.t.repoId, scope(c.t) + ':' + id);
  return attemptKey(c, id, attempt);
}
export function bindExplanation(tx: WriteTx, c: Client, pipeline: string, explanation: string) {
  tx.conn
    .prepare(
      "insert into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'job',?,?,0,'{}',?)",
    )
    .run(c.t.repoId, 'explanation:' + explanation, marker(c, pipeline), c.d.clock.now());
}
export function bound(c: Client, pipeline: string, explanation: string) {
  return !!c.d.db.conn
    .prepare("select 1 from forge_objects where repo_id=? and kind='job' and key=? and state=?")
    .get(c.t.repoId, 'explanation:' + explanation, marker(c, pipeline));
}
export function summary(c: Client, pipeline: string, key: string) {
  return c.d.db.conn
    .prepare(
      `select x.summary from pipeline_explanations x join forge_objects f on f.repo_id=x.repo_id and f.kind='job' and f.key='explanation:'||x.id
 where x.repo_id=? and x.pipeline_id=? and x.state='done' and f.state=? order by x.created_at desc limit 1`,
    )
    .pluck()
    .get(c.t.repoId, pipeline, key);
}
