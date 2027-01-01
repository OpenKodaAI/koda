import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { baseOf, type AutomationsCtx } from './context';
import {
  assertPrecheck,
  columnsOf,
  precheckColumns,
  type Definition,
  type DraftInput,
  type PatchInput,
} from './draft';
import { insertCopy } from './copy';
import type { Dispatcher } from './dispatch';
import { enable, unconfirmed } from './enable';
import {
  OPEN_SQL,
  patchAutomation,
  requireAutomation,
  type AutomationRow,
  type RunRow,
} from './rows';
import { announce, assertRoom, confirms, edit, insert, type Owner } from './write';

/** Creating, editing, turning on and off, copying and deleting (L18 §3.2, §4.1). */

const PREFIX = { workspace: 'aut', agent: 'rtn' } as const;

export function createDefinitions(ctx: AutomationsCtx, dispatcher: Pick<Dispatcher, 'cancel'>) {
  const { db, clock } = ctx;

  /** The address and the secret of a webhook. The vault writes on its own, before the row. */
  async function hook(id: string, principal: Principal, token?: string | null) {
    return {
      webhook_token: token ?? ctx.token(),
      webhook_secret_ref: await ctx.secrets.create(id, principal),
    } satisfies Definition;
  }

  /** The text of an agent gets no address before a person confirms it (§5.15). */
  function needsHook(row: AutomationRow, patch: PatchInput, principal: Principal): boolean {
    if ((patch.trigger?.kind ?? row.trigger_kind) !== 'webhook') return false;
    if (confirms(row, patch, principal))
      return row.webhook_token === null || row.webhook_secret_ref === null;
    return row.webhook_token === null && row.author_kind === 'user';
  }

  /** Removes a secret that no row came to hold. */
  async function holding<T>(id: string, principal: Principal, write: () => T): Promise<T> {
    try {
      return write();
    } catch (error) {
      db.write((tx) => ctx.secrets.remove(tx, id, principal));
      throw error;
    }
  }

  return {
    async create(owner: Owner, draft: DraftInput, principal: Principal): Promise<string> {
      const id = ctx.ids.next(PREFIX[owner]);
      // Checked before the vault is asked for a secret, and again with the write.
      columnsOf(ctx, owner, draft);
      db.write((tx) => assertRoom(tx, owner, draft.agentId));
      const webhook = draft.trigger.kind === 'webhook' ? await hook(id, principal) : {};
      return holding(
        id,
        principal,
        () => db.write((tx) => insert(ctx, tx, owner, draft, { id, webhook, principal })).id,
      );
    },

    async update(id: string, patch: PatchInput, principal: Principal): Promise<void> {
      const stored = requireAutomation(db.conn, id);
      columnsOf(ctx, stored.owner_kind, patch, stored);
      const needs = needsHook(stored, patch, principal);
      const webhook = needs ? await hook(id, principal, stored.webhook_token) : {};
      const write = () => db.write((tx) => edit(ctx, tx, id, patch, { webhook, principal }));
      const refused = needs ? await holding(id, principal, write) : write();
      // The edit is saved. Only turning it on was refused.
      if (refused) throw new KodaError(refused);
    },

    setEnabled(id: string, on: boolean, principal: Principal): void {
      const code = db.write((tx) => {
        const automation = requireAutomation(tx.conn, id);
        if (!on) {
          // A stronger reason stays: turning it off twice must not hide what has to be fixed.
          if (automation.enabled === 1) ctx.pause(tx, automation, 'user', principal);
          return null;
        }
        const refused = enable(ctx, tx, automation, principal);
        if (!refused)
          announce(ctx, tx, requireAutomation(tx.conn, id), 'automation.updated', { principal });
        return refused;
      });
      // Thrown after the commit: the cause that was found is recorded.
      if (code) throw new KodaError(code);
    },

    async duplicate(id: string, name: string, principal: Principal): Promise<string> {
      const source = requireAutomation(db.conn, id);
      const copyId = ctx.ids.next(PREFIX[source.owner_kind]);
      const webhook =
        source.trigger_kind === 'webhook' && !unconfirmed(source)
          ? await hook(copyId, principal)
          : { webhook_token: null, webhook_secret_ref: null };
      return holding(copyId, principal, () =>
        db.write((tx) => {
          const row = requireAutomation(tx.conn, id);
          assertRoom(tx, row.owner_kind, row.agent_id);
          insertCopy(ctx, tx, row, { ...webhook, id: copyId, name }, principal);
          return copyId;
        }),
      );
    },

    /** In the caller's transaction, so an agent and its routines go together. */
    remove(tx: WriteTx, id: string, principal: Principal): void {
      const automation = requireAutomation(tx.conn, id);
      const open = tx.conn
        .prepare<[string], RunRow>(
          `select * from automation_runs where automation_id = ? and status in ${OPEN_SQL}`,
        )
        .all(id);
      for (const run of open) dispatcher.cancel(tx, run, principal);
      const payloads = tx.conn
        .prepare<[string], RunRow>(
          'select * from automation_runs where automation_id = ? and payload_blob is not null',
        )
        .all(id);
      for (const run of payloads)
        if (run.payload_blob !== null) ctx.payloads.drop(tx, run.payload_blob, run.id);
      ctx.secrets.remove(tx, id, principal);
      ctx.elsewhere?.changed(tx, id, 'delete');
      tx.conn.prepare('delete from automations where id = ?').run(id);
      ctx.emit(tx, 'automation.deleted', principal, baseOf(automation));
      ctx.touch(tx, id, 'delete');
      tx.afterCommit(ctx.engine.sweep);
      tx.afterCommit(ctx.reschedule);
    },

    setPrecheck(
      id: string,
      precheck: { argv: string[]; cwd?: string | undefined } | null,
      principal: Principal,
    ): void {
      db.write((tx) => {
        const row = requireAutomation(tx.conn, id);
        const columns = precheckColumns(precheck);
        assertPrecheck({ ...row, ...columns });
        patchAutomation(tx.conn, id, {
          ...columns,
          last_fingerprint: null,
          rev: row.rev + 1,
          updated_at: clock.now(),
        });
        announce(ctx, tx, row, 'automation.updated', { principal });
      });
    },
  };
}

export type Definitions = ReturnType<typeof createDefinitions>;
