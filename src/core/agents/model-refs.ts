import type { ChangeFeed, Db } from '../db';
import type { AgentModelRef, AgentModelRefs } from './ports';

/**
 * `AgentModelRefs` over the `agents` table (L10 §2 model columns), the one implementation offered
 * to L04: model-policy reads it for `providers.modelUsage` and the reachability rule, providers for
 * credential pins and connection removal (L04 §5.2). `deleting` rows are left out. It needs no
 * other module, so compose builds it before providers, model-policy and the agents module.
 */

interface RefRow {
  id: string;
  name: string;
  provider_id: string | null;
  model_id: string | null;
  credential_id: string | null;
  fallback_model_id: string | null;
  fallback_allow_crossing: number;
}

const COLUMNS =
  'id, name, provider_id, model_id, credential_id, fallback_model_id, fallback_allow_crossing';
const LIVE = "state != 'deleting'";

function refOf(row: RefRow): AgentModelRef {
  return {
    id: row.id,
    name: row.name,
    providerId: row.provider_id,
    modelId: row.model_id,
    credentialId: row.credential_id,
    fallbackModelId: row.fallback_model_id,
    fallbackAllowCrossing: row.fallback_allow_crossing === 1,
  };
}

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(', ');

export function modelRefsOverDb(deps: {
  db: Db;
  feed: ChangeFeed;
  clock: { now(): number };
}): AgentModelRefs {
  const { db, feed, clock } = deps;
  const byId = db.conn.prepare(`select ${COLUMNS} from agents where id = ? and ${LIVE}`);
  const byModel = db.conn.prepare(
    `select ${COLUMNS} from agents
      where ${LIVE} and (model_id = ? or fallback_model_id = ?)
      order by sort_key, id`,
  );
  const select = (where: string, args: readonly string[]) =>
    db.conn
      .prepare(`select id, name from agents where ${LIVE} and (${where}) order by sort_key, id`)
      .all(...args) as { id: string; name: string }[];
  return {
    get(agentId) {
      const row = byId.get(agentId) as RefRow | undefined;
      return row ? refOf(row) : undefined;
    },
    referencing: (modelId) => (byModel.all(modelId, modelId) as RefRow[]).map(refOf),
    pinsOfCredential: (credentialId) => select('credential_id = ?', [credentialId]),
    usersOfConnection(connectionId, credentialIds) {
      const pins = credentialIds.length
        ? ` or credential_id in (${placeholders(credentialIds.length)})`
        : '';
      return select(`provider_id = ? or fallback_provider_id = ?${pins}`, [
        connectionId,
        connectionId,
        ...credentialIds,
      ]);
    },
    unpinCredentials(tx, credentialIds) {
      if (credentialIds.length === 0) return [];
      const ids = tx.conn
        .prepare(
          `select id from agents where credential_id in (${placeholders(credentialIds.length)})
            order by sort_key, id`,
        )
        .pluck()
        .all(...credentialIds) as string[];
      if (ids.length === 0) return [];
      const unpin = tx.conn.prepare(
        'update agents set credential_id = null, rev = rev + 1, updated_at = ? where id = ?',
      );
      for (const id of ids) unpin.run(clock.now(), id);
      feed.append(
        tx,
        ids.map((id) => ({ topic: 'agents', entityId: id, op: 'upsert' as const })),
      );
      return ids;
    },
  };
}
