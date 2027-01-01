import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Usage, UsageReport } from '@koda/contracts/entities/reports';
import type { KodaClient } from '@koda/contracts/rpc';
import Database from 'better-sqlite3';

/**
 * What holds after every scenario (L28 §5.7): the reports say what the ledger says (I1), and no
 * program of the scenario is left (I8). That no secret is outside of the vault (I2) is in
 * `canaries.ts`. The fixtures of the scenarios ask, so no test has to.
 */

const NUMBERS = `ifnull(sum(billed_micro), 0) as billed, ifnull(sum(equivalent_micro), 0) as equivalent,
  ifnull(sum(tokens_total), 0) as tokens`;
type Sums = Record<'billed' | 'equivalent' | 'tokens' | 'requests', number>;

/** Null when no call of it has a price. */
const micro = (usd: number | null) => Math.round((usd ?? 0) * 1e6);
const sumsOf = ({ billedUsd, equivalentUsd, tokens, requests }: Usage): Sums => ({
  ...{ billed: micro(billedUsd), equivalent: micro(equivalentUsd), tokens, requests },
});
function same(what: string, found: unknown, expected: unknown): void {
  const [left, right] = [JSON.stringify(found), JSON.stringify(expected)];
  if (left !== right) throw new Error(`L28 I1: ${what} is ${left} and the ledger has ${right}`);
}

/** I1, over the last 90 days of the Core's clock, to the millionth of a dollar. */
export async function assertLedger(
  client: Pick<KodaClient, 'reports'>,
  db: Database.Database,
): Promise<void> {
  // A run that was just stopped can still write its last call while the report is on its way.
  const written = () => db.prepare('select count(*), total(calls) from usage_events').raw().get();
  let before: unknown;
  let report: UsageReport;
  do {
    before = written();
    report = await client.reports.usage({ range: '90d' });
  } while (JSON.stringify(before) !== JSON.stringify(written()));
  const [first = '', last = ''] = [report.series[0], report.series.at(-1)].map((point) =>
    point?.date.slice(0, 10),
  );
  const ledger = (by: string) =>
    db
      .prepare(
        `select ${by} as id, ${NUMBERS}, ifnull(sum(coalesce(calls, 1)), 0) as requests
         from usage_events where local_bucket between ? and ? group by 1 order by 1`,
      )
      .all(`${first}T00`, `${last}T23`) as (Sums & { id: string })[];
  const [total = { billed: 0, equivalent: 0, tokens: 0, requests: 0 }] = ledger('null').map(
    ({ id: _, ...sums }) => sums,
  );
  same('the total', sumsOf(report.totals), total);
  const byId = (rows: readonly (Usage & { id: string })[]) =>
    rows
      .map((row) => ({ id: row.id, ...sumsOf(row) }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  same('the sum by provider', byId(report.byProvider), ledger("ifnull(provider_id, 'device')"));
  same(
    'the sum by agent',
    byId(report.byAgent).filter((row) => row.id.startsWith('agt_')),
    ledger("ifnull(agent_id, '')").filter((row) => row.id !== ''),
  );
  const purposes = (table: string, requests: string) =>
    db
      .prepare(
        `select purpose as id, ${NUMBERS}, sum(${requests}) as requests from ${table} group by 1 order by 1`,
      )
      .all();
  // Rows of the ledger are deleted by age, and what they added up to is not.
  if (db.prepare('select sum("rows") from usage_hourly').pluck().get() !== null)
    for (const row of purposes('usage_events', 'coalesce(calls, 1)') as (Sums & { id: string })[]) {
      const kept = (purposes('usage_hourly', 'requests') as (Sums & { id: string })[]).find(
        ({ id }) => id === row.id,
      );
      if (!kept || kept.billed < row.billed || kept.requests < row.requests)
        same(`the sum for ${row.id}`, kept, row);
    }
}

/**
 * The same for a Core that is another program. Its runs may still be ending, so a row that came
 * between the two reads asks for both again.
 */
export async function assertLedgerOf(
  ask: <T>(question: (client: KodaClient) => Promise<T>) => Promise<T>,
  file: string,
): Promise<void> {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  const written = db
    .prepare('select count(*) || max(rowid) || total(billed_micro) from usage_events')
    .pluck();
  try {
    for (let tries = 0; ; tries += 1) {
      const before = written.get();
      try {
        return await ask((client) => assertLedger(client, db));
      } catch (error) {
        if (before === written.get() || tries === 5) throw error;
      }
    }
  } finally {
    db.close();
  }
}

interface Program {
  pid: number;
  parent: number;
  /** Its words and its folder. */
  about: string;
}

/** The programs of this computer. Windows has no quick way (see `assertNoneListed`). */
function programs(): Program[] {
  if (process.platform === 'linux')
    return readdirSync('/proc')
      .filter((name) => /^\d+$/.test(name))
      .flatMap((name) => {
        try {
          const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
          const [state, parent] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
          if (state === 'Z') return [];
          const words = readFileSync(`/proc/${name}/cmdline`, 'utf8').replaceAll('\0', ' ');
          const about = `${words}\n${readlinkSync(`/proc/${name}/cwd`)}`;
          return [{ pid: Number(name), parent: Number(parent), about }];
        } catch {
          // It ended while it was read, or it belongs to somebody else.
          return [];
        }
      });
  if (process.platform !== 'darwin') return [];
  return execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,stat=,command='], { encoding: 'utf8' })
    .split('\n')
    .flatMap((line) => {
      const [, pid, parent, state = '', about = ''] =
        /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
      return pid === undefined || state.startsWith('Z') || about.startsWith('ps -axww')
        ? []
        : [{ pid: Number(pid), parent: Number(parent), about }];
    });
}

/** The children of this process and theirs, and every program that names one of the folders. */
function ofScenario(roots: readonly string[]): Program[] {
  const all = programs();
  const mine = new Set([process.pid]);
  for (let size = 0; size !== mine.size;) {
    size = mine.size;
    for (const { pid, parent } of all) if (mine.has(parent)) mine.add(pid);
  }
  return all.filter(
    ({ pid, about }) =>
      pid !== process.pid && (mine.has(pid) || roots.some((root) => about.includes(root))),
  );
}

const ENDS_MS = 10_000;

/**
 * I8 as the Core knows it: after its end no program is listed as running. It is the only sign on
 * Windows, where asking the system for every program of a test would take longer than the test. A
 * program of an SSH host stays listed on purpose: the next link ends it or takes it back (L24b §4.2).
 */
export function assertNoneListed(file: string): void {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const listed = db
      .prepare('select owner, pid from processes where ended_at is null and host_id is null')
      .all();
    if (listed.length > 0) throw new Error(`L28 I8: still listed: ${JSON.stringify(listed)}`);
  } finally {
    db.close();
  }
}

/** I8. Ask for it when the scenario begins, and call what it gives after its Core has ended. */
export function programsOf(roots: readonly string[], patience = ENDS_MS): () => Promise<void> {
  const before = new Set(ofScenario(roots).map(({ pid }) => pid));
  return async () => {
    const until = performance.now() + patience;
    for (;;) {
      const left = ofScenario(roots).filter(({ pid }) => !before.has(pid));
      if (left.length === 0) return;
      if (performance.now() > until)
        throw new Error(
          `L28 I8: still running: ${left.map(({ pid, about }) => `${pid} ${about.slice(0, 200)}`).join('; ')}`,
        );
      await sleep(50);
    }
  };
}
