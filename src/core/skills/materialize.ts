import type { ContextService } from '@koda/contracts/rpc/context-service';
import { KodaError } from '../kernel';
import { ensureFamily, family } from './cli-root';
import { checkouts } from './cli-store';
import { canMaterialize, synced, untouched, type Verified } from './cli-ready';
import { syncRoot, warn, type Demand } from './checkout';
import { resolveEdit, type Reader } from './external';
import type { Library } from './library';
import type { SkillLease, SkillSession } from './ports';
import { view } from './queries';
import type { Context } from './records';

interface Live extends Reader {
  root: string;
  external: boolean;
  ready?: ReadonlyMap<string, Verified>;
}
function identity(ctx: Context, agentId: string, sessionId: string): Live {
  const session = ctx.cli?.session(agentId, sessionId);
  if (!session) throw new KodaError('guardrail.denied');
  const root = family(ctx, session);
  return {
    agentId,
    sessionId,
    root,
    external: !!session.external,
    ...(session.hostId ? { hostId: session.hostId } : {}),
  };
}

function plan(lib: Library, live: Live[]) {
  const requests = new Map<string, Demand>();
  for (const reader of live) {
    try {
      const { agentId, sessionId } = reader;
      if (identity(lib.ctx, agentId, sessionId).root !== reader.root)
        throw new KodaError('guardrail.denied');
      for (const row of lib.enabled(agentId, reader)) {
        if (!view(lib.ctx, row, agentId).available) continue;
        const wanted = requests.get(row.id) ?? { row, readers: [] };
        wanted.readers.push(reader);
        requests.set(row.id, wanted);
      }
    } catch {
      warn(lib.ctx, [reader]);
    }
  }
  return requests;
}

export function createMaterializer(lib: Library) {
  const { ctx } = lib;
  const lock = ctx.archives.createKeyedMutex();
  const all = new Set<Live>();
  const jobs = new Set<Promise<void>>();
  const readers = (root: string) => [...all].filter((r) => r.root === root);
  async function refresh(root: string, starting?: Live, closing?: Live) {
    await lock.run(root, async () => {
      const prior = readers(root);
      for (const reader of prior) delete reader.ready;
      if (closing) all.delete(closing);
      if (starting) all.add(starting);
      const active = readers(root);
      try {
        if (active.length) ensureFamily(ctx, root);
        const requests = plan(lib, active);
        const confirmed = await syncRoot(ctx, root, requests, prior);
        // Two processes can share a directory while only one still has a given skill enabled.
        for (const reader of active)
          reader.ready = new Map(
            [...confirmed].filter(([id]) => requests.get(id)?.readers.includes(reader)),
          );
      } catch {
        warn(ctx, active);
      }
    });
  }
  lib.onChange(() => {
    for (const root of new Set([...all].map((r) => r.root))) {
      const job = refresh(root);
      jobs.add(job);
      void job.finally(() => jobs.delete(job));
    }
  });

  async function settle() {
    while (jobs.size) await Promise.all([...jobs]);
  }
  async function materialize(agentId: string, sessionId: string): Promise<SkillLease> {
    const live = identity(ctx, agentId, sessionId);
    const { root } = live;
    await refresh(root, live);
    let released: Promise<void> | undefined;
    return {
      root,
      synced() {
        if (released || !all.has(live)) return false;
        try {
          const session = ctx.cli?.session(agentId, sessionId);
          return (
            !!session && family(ctx, session) === root && synced(lib, agentId, session, live.ready)
          );
        } catch {
          return false;
        }
      },
      untouched: () => !released && all.has(live) && untouched(live.ready),
      async beforeTurn() {
        if (released) throw new KodaError('guardrail.denied');
        if (identity(ctx, agentId, sessionId).root !== root)
          throw new KodaError('guardrail.denied');
        await refresh(root);
      },
      release() {
        return (released ??= refresh(root, undefined, live));
      },
    };
  }

  const resolveExternalEdit: ContextService<'skills'>['resolveExternalEdit'] = async (
    { skillId, root, accept },
    { principal },
  ) => {
    if (principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
    return lock.run(root, () => resolveEdit(ctx, root, skillId, accept));
  };

  return {
    settle,
    canMaterialize(agentId: string, session: SkillSession) {
      try {
        return canMaterialize(lib, agentId, session);
      } catch {
        return false;
      }
    },
    materialize,
    resolveExternalEdit,
    async recover() {
      if (!all.size)
        ctx.db.write((tx) =>
          tx.conn.prepare('update skill_materializations set ref_count=0').run(),
        );
      for (const root of new Set(checkouts(ctx).map((item) => item.root))) await refresh(root);
    },
    async close() {
      await settle();
      for (const reader of [...all]) await refresh(reader.root, undefined, reader);
    },
  };
}
