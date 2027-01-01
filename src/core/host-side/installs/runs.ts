import { HostAutomationRunSchema } from '@koda/contracts/link/automations';
import type { WriteTx } from '../../db';
import { readRunRow } from '../../work/automations';
import type { HostInstallsDeps, InstallServices } from './ports';

/**
 * The runs of installed automations in the order in which they ended (L24b §5.33.9). Each gets its
 * number in the transaction that ends it. A number and not a time, because a clock can go back.
 */

const SEEN = 'automationRunsSeen';
const NUMBER = `insert or ignore into link_automation_runs (arn_id, install_id, generation)
  select a.id, coalesce(l.install_id, i.install_id), i.generation
    from automation_runs a
    join (select install_id, generation from link_installs where automation_id = @id
            order by desired = 'removed', applied_at desc, rowid desc limit 1) i
    left join link_runs l on l.run_id = a.run_id
   where a.automation_id = @id and a.ended_at is not null
     and not exists (select 1 from link_automation_runs n where n.arn_id = a.id)
   order by a.ended_at, a.rowid`;

export function createInstallRuns(deps: Pick<HostInstallsDeps, 'db' | 'targets'>) {
  const { conn } = deps.db;
  const read = conn.prepare('select value from link_state where key = ?').pluck();
  const page = conn.prepare<
    [number, number],
    { seq: number; arn_id: string; install_id: string; generation: number }
  >(
    'select seq, arn_id, install_id, generation from link_automation_runs where seq > ? order by seq limit ?',
  );
  const head = conn.prepare('select coalesce(max(seq), 0) from link_automation_runs').pluck();
  const waiting = conn
    .prepare(
      `select count(*) from link_automation_runs n join automation_runs a on a.id = n.arn_id
        where a.automation_id = ? and n.seq > ?`,
    )
    .pluck();
  const seen = () => Number(read.get(SEEN) ?? 0);

  return {
    /** Joins the transaction of every change of a run. */
    number: (tx: WriteTx, automationId: string) =>
      void tx.conn.prepare(NUMBER).run({ id: automationId }),
    /** Ended runs that the desktop does not have yet. */
    unseen: (automationId: string) => waiting.get(automationId, seen()) as number,
    /** The place that comes back says that everything before it is stored there. */
    acknowledge(tx: WriteTx, at: number): void {
      if (at <= seen() || at > (head.get() as number)) return;
      tx.conn
        .prepare(
          `insert into link_state (key, value) values (?, ?)
             on conflict (key) do update set value = excluded.value`,
        )
        .run(SEEN, String(at));
      tx.conn
        .prepare(
          `delete from link_automation_runs where seq <= ?
             and arn_id not in (select id from automation_runs) and seq < ?`,
        )
        .run(at, head.get());
    },
    after(cursor: number, limit: number): Awaited<ReturnType<InstallServices['runsAfter']>> {
      const from = cursor > (head.get() as number) ? 0 : cursor;
      const numbered = page.all(from, limit);
      const { runView } = deps.targets();
      const rows = numbered.flatMap(({ arn_id: id, install_id: installId, generation }) => {
        const row = readRunRow(conn, id);
        if (!row) return [];
        const { hostId: _here, ...run } = runView(row);
        return [
          HostAutomationRunSchema.parse({
            ...{ run: { ...run, origin: 'host' }, installId, generation },
            occurrenceKey: row.occurrence_key,
          }),
        ];
      });
      const last = numbered.at(-1)?.seq ?? from;
      return { rows, cursor: last === 0 ? null : String(last) };
    },
  };
}
export type InstallRuns = ReturnType<typeof createInstallRuns>;
