import type { UsageWindowView } from '@koda/contracts/entities/provider';
import type { ProvidersContext } from './context';
import { windowsOf } from './usage-windows';

/** Plans and limits for the reports and alerts of L21. Reads only what L04 stored. */

/** Past periods shown for each window (L21 §5.6). */
const PEAKS = 7;

export function createPlanSource(ctx: ProvidersContext) {
  const { conn } = ctx.db;
  const periods = conn.prepare(
    `select connection_id as connectionId, credential_id as credentialId, plan_name as name,
        monthly_micro as monthlyMicro, valid_from as "from", valid_to as "to"
       from plan_periods where valid_from < ? and coalesce(valid_to, ?) > ?
      order by connection_id, valid_from, id`,
  );
  const peaks = conn
    .prepare(
      `select peak_used from usage_window_history where credential_id = ? and window_key = ?
        order by window_end desc limit ${PEAKS}`,
    )
    .pluck();
  return {
    periods(from: number, to: number) {
      // An open period lasts at least until the end of the range.
      return periods.all(to, to, from) as {
        connectionId: string;
        credentialId: string;
        name: string | null;
        monthlyMicro: number | null;
        from: number;
        to: number | null;
      }[];
    },
    windows() {
      const owner = new Map(ctx.store.allCredentials().map((c) => [c.id, c.connection_id]));
      return ctx.store.allWindows().flatMap((row) => {
        const connectionId = owner.get(row.credential_id);
        if (connectionId === undefined) return [];
        return {
          connectionId,
          credentialId: row.credential_id,
          windowKey: row.window_key,
          label: row.label,
          used: row.used,
          resetsAt: row.resets_at,
        };
      });
    },
    limits() {
      return ctx.store.connections().map(({ id, default_credential_id: credential }) => {
        const windows: UsageWindowView[] = credential === null ? [] : windowsOf(ctx, credential);
        const history = Object.fromEntries(
          windows.map((w) => [w.id, (peaks.all(credential, w.id) as number[]).reverse()]),
        );
        return { connectionId: id, windows, history };
      });
    },
  };
}
