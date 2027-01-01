import * as z from 'zod';
import { deferThreshold, layout, loadedNames } from '../registry/layout';
import { KodaError } from '../../kernel';
import { availability } from '../registry/availability';
import type { Db, SettingsRepository } from '../../db';
import type { Registry } from '../registry/registry';

/**
 * `tools.forSession` (L08 §3.1, §5.8): the deferred tools loaded into a session and
 * `ContextUsage.deferred` — count and token sum of exposed deferred definitions not loaded yet, per
 * category (`tools` native, `integrations` MCP and integration).
 */

export interface SessionTools {
  loaded: string[];
  deferred: { id: 'tools' | 'integrations'; tokens: number; count: number }[];
}

const Owner = z.object({ agent_id: z.string().nullable() }).optional();

function sessionAgent(db: Db, sessionId: string) {
  const row = Owner.parse(
    db.conn
      .prepare(
        `select c.lead_agent_id as agent_id from sessions s join conversations c
      on c.id = s.conversation_id where s.id = ?`,
      )
      .get(sessionId),
  );
  if (!row) throw new KodaError('session.not_found', { params: { sessionId } });
  return row.agent_id ?? '';
}

export function sessionTools(
  deps: { db: Db; settings: SettingsRepository; registry: Registry },
  session: { sessionId: string },
): SessionTools {
  const { sessionId } = session;
  const { available, names, threshold } = deps.db.conn.transaction(() => {
    const agentId = sessionAgent(deps.db, sessionId);
    const ctx = availability(deps.db, { agentId, sessionId, runId: '' });
    return {
      available: deps.registry.sessionSelection(ctx),
      names: loadedNames(deps.db, sessionId),
      threshold: deferThreshold(deps.settings),
    };
  })();
  const views = available();
  const current = new Set(views.filter((v) => v.deferred).map((v) => v.name));
  const loaded = names.filter((name) => current.has(name));
  const { pending } = layout(deps, views, sessionId, null, loaded, threshold);
  const sums = { tools: { tokens: 0, count: 0 }, integrations: { tokens: 0, count: 0 } };
  for (const view of pending) {
    const bucket = view.origin === 'native' ? sums.tools : sums.integrations;
    bucket.tokens += view.tokenEstimate;
    bucket.count += 1;
  }
  return {
    loaded,
    deferred: (['tools', 'integrations'] as const)
      .filter((id) => sums[id].count > 0)
      .map((id) => ({ id, ...sums[id] })),
  };
}
