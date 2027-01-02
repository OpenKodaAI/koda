import { McpServerViewSchema } from '@koda/contracts/entities/mcp';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { LaunchManager } from './ports';
import { readServer, adoptServer, type Server } from './records';
import { prepare, type Deps } from './prepare';
import { openSession, end } from './session';
import { discard } from './installation';
import { createLogs } from './logs';
import { accountName, accountDraft } from './binding';

type Manager = Pick<LaunchManager, 'stageAccount' | 'stopAccount' | 'hasAccount' | 'removeAccount'>;
export function accountSessions(
  d: Deps,
  stop: (id: string) => Promise<void>,
  combined: (s: AbortSignal) => AbortSignal,
): Manager {
  function find(accountId: string) {
    const rows = d.db.conn
      .prepare<[string], { id: string }>(
        'SELECT id FROM mcp_servers WHERE integration_account_id=? LIMIT 2',
      )
      .all(accountId);
    if (rows.length > 1) throw new KodaError('db.conflict');
    return rows[0] ? readServer(d, rows[0].id) : undefined;
  }
  function adopt(tx: WriteTx, accountId: string, candidate: Server) {
    const prior = find(accountId);
    const id = prior?.id ?? candidate.id;
    const row = {
      ...candidate,
      id,
      config: { ...candidate.config, name: accountName(accountId) },
      accountId: McpServerViewSchema.shape.accountId.parse(accountId),
    };
    adoptServer(d, tx, row, prior);
    if (prior)
      tx.afterCommit(() => {
        void stop(id).catch(() => {});
      });
    return { serverId: id, created: !prior };
  }
  return {
    async stageAccount(accountId, binding, probe, signal) {
      const abort = combined(signal);
      const controller = new AbortController();
      const cancel = () => controller.abort();
      abort.addEventListener('abort', cancel, { once: true });
      if (abort.aborted) cancel();
      const previewDeps = {
        ...d,
        accountBinding: async () => binding,
        catalogueIntegrity: binding.integrity,
      };
      const run = async () => {
        const draft = accountDraft(binding, accountId);
        const { row, preview } = await prepare(previewDeps, draft, controller.signal);
        row.accountId = McpServerViewSchema.shape.accountId.parse(accountId);
        row.origin = 'integration';
        const logs = createLogs(d, row.id);
        let committed = false;
        let closed = false;
        const close = async () => {
          if (closed) return;
          closed = true;
          const lock = row.pins.lockId;
          if (!committed && lock) d.db.write((tx) => d.locks.drop(tx, lock, row.id));
          await discard(preview);
        };
        try {
          const session = await openSession(
            previewDeps,
            row,
            logs,
            controller,
            'preview',
            preview,
            true,
          );
          try {
            const value = await probe(session.peer, controller.signal);
            if (controller.signal.aborted) throw new KodaError('rpc.cancelled');
            return {
              value,
              close,
              commit(tx: WriteTx, owner: string) {
                if (closed || committed || abort.aborted) throw new KodaError('rpc.cancelled');
                const adopted = adopt(tx, owner, row);
                const lock = row.pins.lockId;
                if (lock && row.id !== adopted.serverId) d.locks.drop(tx, lock, row.id);
                tx.afterCommit(() => {
                  committed = true;
                });
                return adopted;
              },
            };
          } finally {
            await end(session);
          }
        } catch (error) {
          await close();
          throw error;
        } finally {
          logs.close();
        }
      };
      try {
        return await run();
      } finally {
        abort.removeEventListener('abort', cancel);
      }
    },
    hasAccount: (id) => !!find(id),
    async stopAccount(id) {
      const row = find(id);
      if (row) await stop(row.id);
    },
    removeAccount(tx, id) {
      const row = find(id);
      if (!row) return;
      if (row.pins.lockId) d.locks.drop(tx, row.pins.lockId, row.id);
      tx.afterCommit(() => {
        void stop(row.id).catch(() => {});
      });
    },
  };
}
