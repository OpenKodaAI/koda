import { visibility } from './visibility';
import type { ForgeResource } from '@koda/contracts/entities/forge';
import { Client } from './client';
import type { Pool } from './quota';
import type { Sync } from './sync';
import { fail, scope } from './protocol';
import { refreshPulls, detail } from './pulls';
import { refreshIssues } from './issues';
import { pipeline, refreshPipelines } from './pipelines';

export function eventsFor(pool: Pool, sync: Sync) {
  const d = pool.deps;
  const active = new Map<string, Promise<void>>();
  async function refresh(c: Client, resource: string) {
    if (resource === 'pulls') await refreshPulls(c);
    else if (resource === 'issues') await refreshIssues(c);
    else if (resource === 'pipelines') await refreshPipelines(c);
    else if (resource === 'checks') {
      const keys = d.db.conn
        .prepare(
          "select key from forge_objects where kind='pull' and repo_id=? and state in ('open','draft')",
        )
        .pluck()
        .all(c.t.repoId);
      for (const key of keys)
        if (typeof key === 'string' && key.startsWith(scope(c.t) + ':'))
          await detail(c, Number(key.split(':')[1]));
    } else if (resource.startsWith('pull:')) await detail(c, Number(resource.slice(5)));
    else if (resource.startsWith('pipeline:')) await pipeline(c, resource.slice(9));
    else fail('forge.action_unsupported');
  }
  async function one(c: Client, resource: string) {
    const key = scope(c.t) + resource;
    const running = active.get(key);
    if (running) return running;
    const promise = sync.poll(c, resource, () => refresh(c, resource));
    active.set(key, promise);
    try {
      await promise;
    } finally {
      active.delete(key);
    }
  }
  async function poll(repoId: string, resource?: ForgeResource, signal?: AbortSignal) {
    const c = new Client(pool, repoId, signal);
    for (const kind of resource ? [resource] : ['pulls', 'issues', 'pipelines', 'checks'])
      await one(c, kind);
  }
  const { visible, due, watching } = visibility(d);
  async function tick() {
    for (const { repo, resource, interval } of due()) {
      if (pool.closed.signal.aborted) return;
      try {
        const t = d.resolve(repo);
        if (!t || t.expired || pool.until(t) || (pool.low(t) && interval < 60000)) continue;
        await one(new Client(pool, repo), resource);
      } catch {
        // A disconnected or untrusted project must not stop other subscriptions.
      }
    }
  }
  let started = false;
  function start() {
    if (started) return;
    started = true;
    d.db.write(({ conn }) =>
      conn.prepare("update pipeline_explanations set state='failed' where state='running'").run(),
    );
    function schedule() {
      if (pool.closed.signal.aborted) return;
      const stop = d.clock.setTimer(10000, () => {
        pool.closed.signal.removeEventListener('abort', stop);
        pool.background(tick().finally(schedule));
      });
      pool.closed.signal.addEventListener('abort', stop, { once: true });
    }
    schedule();
  }
  return { watching, visible, start, poll, refresh: one };
}
