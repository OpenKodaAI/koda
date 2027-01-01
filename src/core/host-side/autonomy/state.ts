import * as z from 'zod';
import { PolicySnapshotV1Schema } from '@koda/contracts/link/policy';
import type { Db } from '../../db';
import type { HeldInstall } from './ports';

/**
 * `autonomy_state` and `link_installs` as this package reads them (L24b §2.7). A value that cannot
 * be read counts as never written, so a damaged one never allows anything.
 */

const AmountsSchema = z.object({
  agentDay: z.record(z.string(), z.int().min(0)),
  workspaceMonth: z.int().min(0),
});
const PeriodsSchema = z.object({ agentDay: z.int(), workspaceMonth: z.int() });
const SCHEMAS = {
  enabled: z.boolean(),
  orphanAfterMs: z.int().min(0).nullable(),
  /** `since` is in the time of this host, `theirs` the same in the time of the desktop. */
  envelope: AmountsSchema.extend({
    since: PeriodsSchema.optional(),
    theirs: PeriodsSchema.optional(),
    /** From when the spend counts: the earliest `since` that this period ever had here. */
    from: PeriodsSchema.optional(),
    next: AmountsSchema.optional(),
  }),
  webhookBind: z.object({ port: z.int(), baseUrl: z.string() }).nullable(),
  policy: PolicySnapshotV1Schema,
  /** The highest time since the desktop was here, which was at `desktopAt` (`time.ts`). */
  seen: z.object({ at: z.int(), desktopAt: z.int() }),
  /** The orphan timer ran out, and no reconcile came since. */
  orphaned: z.boolean(),
  /** Runs that a lease stopped. The person decides about them at the desktop. */
  leasePaused: z.array(z.string()),
};
type Values = { [K in keyof typeof SCHEMAS]: z.infer<(typeof SCHEMAS)[K]> };

const INSTALL = `select install_id as installId, automation_id as automationId, generation, desired,
  desired_reason as desiredReason, template_sha256 as templateSha256, lease_until as leaseUntil
  from link_installs`;

export function createAutonomyState(db: Db) {
  const { conn } = db;
  const read = conn.prepare('select value from autonomy_state where key = ?').pluck();
  const write = conn.prepare(
    `insert into autonomy_state (key, value) values (?, ?)
       on conflict (key) do update set value = excluded.value`,
  );
  const drop = conn.prepare('delete from autonomy_state where key = ?');
  const all = conn.prepare<[], HeldInstall>(`${INSTALL} where desired <> 'removed'`);
  const one = conn.prepare<[string], HeldInstall>(
    `${INSTALL} where automation_id = ? and desired <> 'removed'`,
  );

  const byHand = conn.prepare(
    `select 1 from automation_runs where automation_id = ? and cause in ('manual', 'test')
       and ended_at is null limit 1`,
  );

  return {
    askedByHand: (automationId: string) => byHand.get(automationId) !== undefined,
    get<K extends keyof Values>(key: K): Values[K] | undefined {
      const text = read.get(key) as string | undefined;
      if (text === undefined) return undefined;
      try {
        return SCHEMAS[key].parse(JSON.parse(text)) as Values[K];
      } catch {
        return undefined;
      }
    },
    set(values: Partial<Values>): void {
      db.write(() => {
        for (const [key, value] of Object.entries(values)) write.run(key, JSON.stringify(value));
      });
    },
    clear(): void {
      db.write(() => {
        for (const key of Object.keys(SCHEMAS)) drop.run(key);
      });
    },
    lastDesktopAt(): number | undefined {
      const at = Number(read.get('lastDesktopAt'));
      return Number.isSafeInteger(at) && at > 0 ? at : undefined;
    },
    /** The versions of both sides differ, so the desktop could not tell it to stop (§5.22). */
    quiesced: () => read.get('quiesced') === '1',
    /** A desktop of the right version said what it wants of each install. */
    understood(): void {
      if (read.get('quiesced') === '1') db.write(() => write.run('quiesced', '0'));
    },
    /** Every install that the desktop did not take away. */
    installs: () => all.all(),
    install: (automationId: string) => one.get(automationId),
  };
}
export type AutonomyState = ReturnType<typeof createAutonomyState>;
