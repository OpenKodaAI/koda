import * as z from 'zod';
import { HomeGrantsSchema } from '@koda/contracts/link/run-bundle';
import { publishEvent, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { DesiredReason, Install } from '../../work/hosts';
import type { InstallsDeps } from './ports';

/** What a host did not do yet (L24b §4.8 note 1). */
export type Waiting = 'install' | 'update' | 'pause' | 'resume' | 'uninstall';

/** `host_installs` (L24b §2.8). `state` is worked out from the other columns (§4.8). */

export interface InstallRow {
  install_id: string;
  automation_id: string;
  name: string;
  host_id: string;
  state: Install['state'];
  generation: number;
  generation_acked: number | null;
  desired: Install['desired'];
  desired_reason: string | null;
  rev_wanted: number;
  rev_installed: number | null;
  template_sha256: string | null;
  facts_json: string | null;
  install_sent_at: number | null;
  owed_at: number | null;
  uninstall_owed: 0 | 1;
  observed_json: string | null;
  last_error: string | null;
  webhook_path: string | null;
  resume_after: number | null;
  host_last_scheduled: number | null;
  forced_at: number | null;
  /** What another name of this install had handled there. Only until this one works. */
  intake_json: string | null;
  removed_at: number | null;
  /** The person was told that the host did not take the order. */
  told_at: number | null;
  updated_at: number;
}

/** What a run of one agent may ask for and cost, in the content that was made last for it. */
const GivenSchema = z.object({
  homeGrants: HomeGrantsSchema,
  modelIds: z.array(z.string()),
  runCapMicroUsd: z.number().nullable(),
  capBasis: z.enum(['billed', 'equivalent']),
});
/** What the desktop reads of the content that it made last. */
export const FactsSchema = z.object({
  refs: z.array(z.object({ ref: z.string(), kind: z.string(), expiresAt: z.number().optional() })),
  /** Every agent whose policy the host needs. */
  agentIds: z.array(z.string()),
  /** By agent. The automation can have had another one, and its runs may still be on their way. */
  given: z.record(z.string(), GivenSchema),
});
export type Facts = z.infer<typeof FactsSchema>;

/** `lease_expired`, `orphan_stopped`, `failures` or the reason that was wanted. */
export const ObservedSchema = z.object({
  state: z.enum(['active', 'paused']),
  pausedReason: z.string().optional(),
  nextRunAt: z.number().optional(),
  leaseUntil: z.number().nullable().optional(),
  at: z.number(),
});
export type ObservedNow = z.infer<typeof ObservedSchema>;

/** L18 names the reasons with a dash, the table with a line, and one of them has another name. */
export const toColumn = (reason: DesiredReason | null): string | null =>
  reason === 'failures' ? 'auto_pause' : (reason?.replaceAll('-', '_') ?? null);
export const toReason = (column: string | null): DesiredReason | null =>
  (column === 'auto_pause' ? 'failures' : (column?.replaceAll('_', '-') ?? null)) as DesiredReason;

/** The four states of §4.8. */
export function stateOf(
  row: Pick<
    InstallRow,
    'desired' | 'uninstall_owed' | 'forced_at' | 'generation' | 'generation_acked'
  >,
): Install['state'] {
  if (row.desired === 'removed')
    return row.uninstall_owed === 1 && row.forced_at === null ? 'uninstall_owed' : 'desktop';
  return row.generation_acked === row.generation ? 'installed' : 'installing';
}

/** When it was looked at last changes with every answer, and nobody has to read it again for that. */
function isShown(row: InstallRow): string {
  const seen =
    row.observed_json === null ? undefined : ObservedSchema.parse(JSON.parse(row.observed_json));
  const { state, generation, generation_acked: acked, desired, last_error: error } = row;
  const { webhook_path: path, removed_at: removedAt } = row;
  const observed = [seen?.state, seen?.pausedReason, seen?.nextRunAt];
  return JSON.stringify([state, generation, acked, desired, error, path, removedAt, ...observed]);
}

export function createInstallRows(
  deps: Pick<InstallsDeps, 'db' | 'clock' | 'ids' | 'events' | 'domainBus' | 'feed' | 'blobs'>,
) {
  const { conn } = deps.db;
  const one = conn.prepare<[string], InstallRow>(
    'select * from host_installs where install_id = ?',
  );
  const newest = conn.prepare<[string], InstallRow>(
    'select * from host_installs where automation_id = ? order by rowid desc limit 1',
  );
  const wanted = conn.prepare<[], InstallRow>(
    "select * from host_installs where desired <> 'removed' order by rowid",
  );
  // What is waited for first, and what is only kept until its runs are here last.
  const ofHost = conn.prepare<[string], InstallRow>(
    `select * from host_installs where host_id = ?
      order by removed_at is not null, desired <> 'removed', rowid`,
  );
  const ofRun = conn.prepare<[string, string], InstallRow>(
    `select i.* from host_runs h join sessions s on s.id = h.session_id
       join conversations c on c.id = s.conversation_id
       join host_installs i on i.automation_id = c.automation_id and i.host_id = h.host_id
      where h.host_id = ? and h.run_id = ? and h.kind = 'autonomous' order by i.rowid desc`,
  );
  const waiting = conn.prepare<[], InstallRow>(
    'select * from host_installs where owed_at is not null order by rowid',
  );
  const hosts = conn.prepare('select distinct host_id from host_installs').pluck();
  const files = conn
    .prepare('select blob_id from blob_refs where owner_kind = ? and owner_id = ?')
    .pluck();
  const ownerOf = (id: string) => ({ kind: 'link_install' as const, id });

  /** The files of its content that are kept as long as the content names them. */
  function keepFiles(tx: WriteTx, id: string, kept: ReadonlySet<string>): void {
    const owner = ownerOf(id);
    for (const blobId of files.all(owner.kind, owner.id) as string[])
      if (!kept.has(blobId)) deps.blobs.removeRef(tx, blobId, owner);
  }

  const keeps = (id: string, blobId: string) => {
    const owner = ownerOf(id);
    return (files.all(owner.kind, owner.id) as string[]).includes(blobId);
  };

  /** What a person sees of it, on the page of the host and on that of the automation. */
  function shown(tx: WriteTx, row: InstallRow): void {
    deps.feed.append(tx, [
      { topic: 'hosts', entityId: row.host_id, op: 'upsert' },
      { topic: 'automations', entityId: row.automation_id, op: 'upsert' },
    ]);
  }

  /** What happened to it, for the inbox and the log. `from` is the state before, if it moved. */
  function tell(
    tx: WriteTx,
    row: InstallRow,
    more: { from?: InstallRow['state'] } | { waiting: Waiting } | { lost: true },
  ): void {
    const hostId = row.host_id as `hst_${string}`;
    publishEvent(
      deps,
      tx,
      'host.automation_install_changed',
      'system',
      {
        ...{ hostId, automationId: row.automation_id as `aut_${string}` },
        ...{ from: row.state, to: row.state, ...more },
      },
      { entityKind: 'host', entityId: hostId },
    );
  }

  function patch(tx: WriteTx, id: string, values: Partial<InstallRow>): InstallRow {
    const before = one.get(id);
    if (!before) throw new KodaError('core.internal', { detail: 'no install' });
    const next = { ...before, ...values };
    next.state = stateOf(next);
    if (next.owed_at === null) next.told_at = null;
    const names = (Object.keys(next) as (keyof InstallRow)[]).filter(
      (name) => next[name] !== before[name],
    );
    if (names.length > 0)
      tx.conn
        .prepare(
          `update host_installs set ${names.map((name) => `${name} = @${name}`).join(', ')}
            where install_id = @id`,
        )
        .run({ ...next, id });
    if (before.state !== next.state) tell(tx, next, { from: before.state });
    if (isShown(before) !== isShown(next)) shown(tx, next);
    return next;
  }

  return {
    ...{ patch, tell, ownerOf, keepFiles, keeps },
    get: (id: string) => one.get(id),
    newest: (automationId: string) => newest.get(automationId),
    wanted: () => wanted.all(),
    ofHost: (hostId: string) => ofHost.all(hostId),
    waiting: () => waiting.all(),
    /** The installs of the automation that a run of the host belongs to, the newest first. */
    ofRun: (hostId: string, runId: string) => ofRun.all(hostId, runId),
    hosts: () => hosts.all() as string[],
    add(tx: WriteTx, row: Partial<InstallRow> & Pick<InstallRow, 'install_id'>): void {
      const names = Object.keys(row);
      tx.conn
        .prepare(
          `insert into host_installs (${names.join(', ')})
             values (${names.map((name) => `@${name}`).join(', ')})`,
        )
        .run(row);
    },
    /** Nothing of it is left on either side that this record could say something about. */
    drop(tx: WriteTx, id: string): void {
      const row = one.get(id);
      if (!row) return;
      keepFiles(tx, id, new Set());
      tx.conn.prepare('delete from host_installs where install_id = ?').run(id);
      if (row.state !== 'desktop') tell(tx, { ...row, state: 'desktop' }, { from: row.state });
      shown(tx, row);
    },
    factsOf(row: InstallRow): Facts | undefined {
      return row.facts_json === null ? undefined : FactsSchema.parse(JSON.parse(row.facts_json));
    },
    observedOf(row: InstallRow): ObservedNow | undefined {
      return row.observed_json === null
        ? undefined
        : ObservedSchema.parse(JSON.parse(row.observed_json));
    },
  };
}
export type InstallRows = ReturnType<typeof createInstallRows>;
