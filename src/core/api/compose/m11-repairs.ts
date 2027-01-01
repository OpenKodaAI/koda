import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { Embeddings } from '../../memory';
import type { EngineRuns } from '../../engine';
import type { NeedsYouService } from '../../inbox';
import type { ProjectionRebuilders } from '../../storage';
import type { UsageLifecycle } from '../../usage';
import type { Kernel } from './types';

export type Repairs = Omit<Required<ProjectionRebuilders>, 'fts' | 'agent-storage'>;

/** Every owner builds its projection again from the sources (L02 §2.4). */
export function buildRepairs(
  k: Pick<Kernel, 'db'>,
  deps: {
    runs: Pick<EngineRuns['service'], 'rebuildProjection'>;
    needsYou: Pick<NeedsYouService, 'rebuild'>;
    usage: Pick<UsageLifecycle, 'repair'>;
    embeddings: Pick<Embeddings, 'repair'>;
    development(): unknown;
  },
): Repairs {
  return {
    /** One session in each write, so other work gets its turn between two of them. */
    async messages() {
      const sessions = k.db.conn
        .prepare('select id from sessions order by created_at, rowid')
        .pluck()
        .all() as string[];
      for (const id of sessions) {
        const there = k.db.conn.prepare('select 1 from sessions where id = ?').get(id);
        if (there) deps.runs.rebuildProjection(id);
        await yieldTurn();
      }
    },
    inbox: () => deps.needsYou.rebuild(),
    usage: () => deps.usage.repair(),
    vectors: () => deps.embeddings.repair(),
    development: () => void deps.development(),
  };
}
