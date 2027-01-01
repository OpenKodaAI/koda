import { McpServerIdSchema } from '@koda/contracts/entities/mcp';
import type { Principal } from '@koda/contracts/principal';
import type { KeyedMutex } from '../../storage';
import type { createLifecycle } from './lifecycle';
import { removeNamespace } from './namespace';
import type { Deps } from './prepare';
import type { Server } from './records';

export function serverRemoval(
  d: Deps,
  lock: KeyedMutex,
  life: Pick<ReturnType<typeof createLifecycle>, 'mutate'>,
  managed: (id: string) => Server,
) {
  async function remove(id: string, actor: Principal) {
    const current = managed(id);
    return life.mutate(id, async () => {
      await d.authorization.revoke({ serverId: id });
      await d.installations.drop(id);
      const changeSeq = await removeNamespace(d, current, actor, (tx) => {
        tx.conn.prepare('DELETE FROM mcp_servers WHERE id=?').run(id);
        d.secrets.deleteOwned(tx, 'mcp', id, actor);
        if (current.pins.lockId) d.locks.drop(tx, current.pins.lockId, id);
        return d.feed.append(tx, [{ topic: 'mcp', entityId: id, op: 'delete' }]);
      });
      return { value: { ok: true as const }, changeSeq };
    });
  }
  async function removeAgentServers(agentId: string, actor: Principal) {
    const owned = "SELECT id FROM mcp_servers WHERE scope_kind='agent' AND scope_id=?";
    const ids = McpServerIdSchema.array().parse(d.db.conn.prepare(owned).pluck().all(agentId));
    const remains = d.db.conn.prepare(owned + ' AND id=?');
    for (const id of ids)
      await lock.run(id, async () => {
        if (remains.get(agentId, id)) await remove(id, actor);
      });
  }
  return {
    removeAgentServers,
    removeServer: ({ id }: { id: string }) => lock.run(id, () => remove(id, 'local-desktop')),
  };
}
