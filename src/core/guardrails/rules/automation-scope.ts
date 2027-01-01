import type { Principal } from '@koda/contracts/principal';
import { asKodaError, KodaError, type Logger } from '../../kernel';
import type { Db } from '../../db';
import type { RuleStore } from './store';

/** Rules that belong to one automation (L09 §5.14). */

/**
 * A rule for an automation that is not there would wait for nobody. Only the person at this computer
 * writes one, whatever path leads here: it lets a tainted run send without a question.
 */
export function assertAutomation(
  db: Db,
  automationId: string | null | undefined,
  by: Principal,
): void {
  if (automationId == null) return;
  if (by !== 'local-desktop') throw new KodaError('rpc.forbidden');
  const known = db.conn.prepare('select 1 from automations where id = ?').get(automationId);
  if (!known) throw new KodaError('rpc.not_found', { detail: 'automation' });
}

/**
 * Removes the rules of automations that are gone. An id is never used twice, so a rule that waits
 * here for the vault allows nothing in the meantime.
 */
export async function sweepAutomationRules(
  { db, logger }: { db: Db; logger: Pick<Logger, 'warn'> },
  rules: Pick<RuleStore, 'remove'>,
): Promise<void> {
  const orphans = db.conn
    .prepare(
      `select id from guardrail_rules r where automation_id is not null
          and not exists (select 1 from automations a where a.id = r.automation_id)`,
    )
    .pluck();
  for (const id of orphans.all() as string[]) {
    try {
      await rules.remove(id, 'system');
    } catch (error) {
      logger.warn('rule of a deleted automation kept', { code: asKodaError(error).code });
    }
  }
}
