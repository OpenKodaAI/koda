import {
  AutomationIntakeV1Schema,
  AutomationSpecV1Schema,
  type AutomationIntakeV1,
} from '@koda/contracts/link/automations';
import type { Db, WriteTx } from '../../db';

/** `link_installs`, `link_templates` and `install_tombstones` (L24b §2.7). */

export interface InstallRow {
  install_id: string;
  automation_id: string;
  generation: number;
  desired: 'installed' | 'paused' | 'removed';
  desired_reason: string | null;
  rev: number;
  template_sha256: string | null;
  lease_until: number | null;
  resume_after: number;
  applied_at: number;
}
interface PutRow {
  install_id: string;
  rev: number;
  sha256: string;
  handoff_json: string | null;
  intake_json: string | null;
}
export interface Tombstone {
  install_id: string;
  automation_id: string;
  generation: number;
  intake: AutomationIntakeV1;
  last_scheduled_at: number | null;
}
/** A desktop that forgot an install this long ago never asks for it again (R78). */
const KEPT_MS = 90 * 86_400_000;

export const Handoff = AutomationSpecV1Schema.shape.handoff.unwrap();

export function createInstallRows({ conn }: Db) {
  const one = conn.prepare<[string], InstallRow>(
    'select * from link_installs where install_id = ?',
  );
  const all = conn.prepare<[], InstallRow>(
    'select * from link_installs order by applied_at, rowid',
  );
  const put = conn.prepare<[string], PutRow>('select * from link_templates where install_id = ?');
  const tomb = conn.prepare<[string], Omit<Tombstone, 'intake'> & { intake_json: string }>(
    'select * from install_tombstones where install_id = ?',
  );
  const tombs = conn.prepare('select install_id from install_tombstones').pluck();
  const over = conn.prepare<[], InstallRow>(
    `select i.* from link_installs i left join install_tombstones t on t.install_id = i.install_id
      where i.desired = 'removed' and (t.install_id is null or t.dropped_at is not null)`,
  );
  const open = conn.prepare(
    `select 1 from automation_runs where automation_id = ? and ended_at is null limit 1`,
  );

  return {
    install: (id: string) => one.get(id),
    installs: () => all.all(),
    /** Removed, and the desktop does not ask about them any more. */
    over: () => over.all(),
    isOpen: (automationId: string) => open.get(automationId) !== undefined,
    put(id: string) {
      const row = put.get(id);
      return (
        row && {
          ...{ rev: row.rev, sha256: row.sha256 },
          handoff:
            row.handoff_json === null ? undefined : Handoff.parse(JSON.parse(row.handoff_json)),
          intake:
            row.intake_json === null
              ? undefined
              : AutomationIntakeV1Schema.parse(JSON.parse(row.intake_json)),
        }
      );
    },
    tombstone(id: string): Tombstone | undefined {
      const row = tomb.get(id);
      if (!row) return undefined;
      const { intake_json: json, ...rest } = row;
      return { ...rest, intake: AutomationIntakeV1Schema.parse(JSON.parse(json)) };
    },
    write(tx: WriteTx, row: InstallRow): void {
      tx.conn
        .prepare(
          `insert into link_installs (install_id, automation_id, generation, desired,
             desired_reason, rev, template_sha256, lease_until, resume_after, applied_at)
           values (@install_id, @automation_id, @generation, @desired, @desired_reason, @rev,
             @template_sha256, @lease_until, @resume_after, @applied_at)
           on conflict (install_id) do update set generation = excluded.generation,
             desired = excluded.desired, desired_reason = excluded.desired_reason,
             rev = excluded.rev, template_sha256 = excluded.template_sha256,
             lease_until = excluded.lease_until, applied_at = excluded.applied_at`,
        )
        .run(row);
    },
    lease(tx: WriteTx, id: string, until: number | null): void {
      tx.conn
        .prepare('update link_installs set lease_until = ? where install_id = ?')
        .run(until, id);
    },
    keepPut(tx: WriteTx, id: string, { rev, sha256, handoff, intake, at }: PutValues): void {
      const json = (value: unknown) => (value === undefined ? null : JSON.stringify(value));
      tx.conn
        .prepare(
          `insert into link_templates (install_id, rev, sha256, handoff_json, intake_json, at)
           values (?, ?, ?, ?, ?, ?) on conflict (install_id) do update set rev = excluded.rev,
             sha256 = excluded.sha256, handoff_json = excluded.handoff_json,
             intake_json = excluded.intake_json, at = excluded.at`,
        )
        .run(id, rev, sha256, json(handoff), json(intake), at);
    },
    /** What was handled before is written with the first install and is not needed again. */
    intakeUsed: (tx: WriteTx, id: string) =>
      void tx.conn
        .prepare('update link_templates set intake_json = null where install_id = ?')
        .run(id),
    bury(tx: WriteTx, { intake, ...row }: Tombstone, at: number): void {
      tx.conn
        .prepare(
          `insert or ignore into install_tombstones
             (install_id, automation_id, generation, intake_json, last_scheduled_at, at)
           values (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          ...([row.install_id, row.automation_id, row.generation] as const),
          ...([JSON.stringify(intake), row.last_scheduled_at, at] as const),
        );
    },
    /** The ids that the desktop still lists, and the time for those that it does not (R78). */
    listed(tx: WriteTx, ids: ReadonlySet<string>, now: number): void {
      const mark = tx.conn.prepare(
        `update install_tombstones set dropped_at = case when ? then null
           else ifnull(dropped_at, ?) end where install_id = ?`,
      );
      for (const id of tombs.all() as string[]) mark.run(Number(ids.has(id)), now, id);
      tx.conn.prepare('delete from install_tombstones where dropped_at < ?').run(now - KEPT_MS);
    },
    /** The row of a removed install that the desktop does not ask about any more. */
    forget(tx: WriteTx, id: string): void {
      tx.conn.prepare('delete from link_installs where install_id = ?').run(id);
      tx.conn.prepare('delete from link_templates where install_id = ?').run(id);
    },
  };
}
export type InstallRows = ReturnType<typeof createInstallRows>;
interface PutValues {
  rev: number;
  sha256: string;
  handoff: ReturnType<typeof Handoff.parse> | undefined;
  intake: AutomationIntakeV1 | undefined;
  at: number;
}
