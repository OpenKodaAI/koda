import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { AutomationsCtx } from './context';
import { announce } from './write';
import { patchAutomation, requireAutomation, type AutomationRow } from './rows';

/** The signing secret of a webhook trigger (L18 §3.2, §7). Its value stays in the vault. */

export function createHookSecrets(ctx: AutomationsCtx) {
  const { db, clock } = ctx;
  return {
    /** A new secret ends the old one at once (R4134). */
    async rotate(id: string, principal: Principal): Promise<string> {
      const { webhook_token: token, webhook_secret_ref: current } = requireAutomation(db.conn, id);
      if (token === null) throw new KodaError('secret.not_found');
      if (current !== null && ctx.secrets.health(current) !== 'missing') {
        await ctx.secrets.rotate(current, id, principal);
        db.write((tx) =>
          announce(ctx, tx, requireAutomation(tx.conn, id), 'automation.updated', { principal }),
        );
        return ctx.secrets.reveal(current, principal);
      }
      // Nothing to replace: it came with an import, or the vault was reset.
      const ref = await ctx.secrets.create(id, principal);
      db.write((tx) => {
        const stored = requireAutomation(tx.conn, id);
        patchAutomation(tx.conn, id, { webhook_secret_ref: ref, updated_at: clock.now() });
        announce(ctx, tx, stored, 'automation.updated', { principal });
      });
      return ctx.secrets.reveal(ref, principal);
    },

    async reveal(id: string, principal: Principal): Promise<string> {
      const ref = requireAutomation(db.conn, id).webhook_secret_ref;
      if (ref === null) throw new KodaError('secret.not_found');
      return ctx.secrets.reveal(ref, principal);
    },

    take(
      id: string,
      { formId, scheme }: { formId: string; scheme: AutomationRow['webhook_scheme'] },
      principal: Principal,
    ): void {
      db.write((tx) => {
        const row = requireAutomation(tx.conn, id);
        if (row.webhook_token === null) throw new KodaError('secret.not_found');
        ctx.secrets.remove(tx, id, principal);
        const ref = ctx.secrets.claim(tx, formId, id);
        patchAutomation(tx.conn, id, {
          webhook_secret_ref: ref,
          webhook_scheme: scheme,
          rev: row.rev + 1,
          updated_at: clock.now(),
        });
        announce(ctx, tx, row, 'automation.updated', { principal });
      });
    },
  };
}
