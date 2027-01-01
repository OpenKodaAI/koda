import type { WriteTx } from '../../db';
import { isKodaError } from '../../kernel';
import type { Installs } from '../../work/hosts';
import type { CoreSession, ReconnectStep } from '../link/ports';
import type { InstalledTemplate } from '../runs/ports';
import type { VaultWant } from '../vault';
import { createAnswers } from './answers';
import { createContents } from './contents';
import type { InstallsDeps } from './ports';
import { createReconcile } from './reconcile';
import { createRecords } from './records';
import { createRenewals } from './renewals';
import { createRest } from './rest';
import { createInstallRows, type InstallRow } from './rows';
import { createRunSync } from './runs';
import { tellWaiting } from './waiting';

export type { Built, InstallsDeps } from './ports';

const HOUR = 3_600_000;
/** A lease lasts for days, and it is given again at least once in each (§4.8 rule 2). */
const REPEAT_MS = 20 * HOUR;

/** The automations of this desktop on its hosts (L24b §4.8, §5.33.4). */
export function createInstalls(deps: InstallsDeps) {
  const { db, clock, cores, sync, logger } = deps;
  const rows = createInstallRows(deps);
  const contents = createContents(deps, rows);
  const answers = createAnswers(deps, { rows, contents });
  const renewals = createRenewals();
  const reconcile = createReconcile(deps, { rows, contents, answers, renewals, prepare });
  const rest = createRest(clock, (hostId) => deps.deliver(hostId));
  const runs = createRunSync(deps, rows);
  /** The place of the last run that each link told of. */
  const heads = new WeakMap<CoreSession, number>();
  /** How long the leases were that each link gave. */
  const leases = new WeakMap<CoreSession, number | null>();
  const leaseOf = (hostId: string) => deps.host(hostId)?.leaseMs ?? null;
  let tick: (() => void) | undefined;

  /** What the host has to have before the installs: their credentials, and no others (§5.33.3). */
  function want(hostId: string): void {
    const wants = new Map<string, VaultWant & { scope: string[] }>();
    const ofAccounts = new Set<string>();
    for (const row of rows.ofHost(hostId)) {
      if (row.removed_at !== null) continue;
      for (const { ref, kind, expiresAt } of rows.factsOf(row)?.refs ?? []) {
        if (kind === 'integration') {
          ofAccounts.add(ref);
          continue;
        }
        const one = wants.get(ref) ?? {
          ...{ ref, kind: kind as VaultWant['kind'], scope: [] },
          ...(expiresAt === undefined ? {} : { expiresAt }),
        };
        if (!one.scope.includes(row.automation_id)) one.scope.push(row.automation_id);
        wants.set(ref, one);
      }
    }
    deps.accounts.settle(hostId, ofAccounts);
    // It sends all of them after its commit.
    db.write((tx) => deps.vault.want(tx, hostId, [...wants.values()]));
  }

  async function prepare(hostId: string): Promise<boolean> {
    const any = await contents.refresh(hostId);
    if (any) want(hostId);
    return any;
  }

  /** What the host still has to answer for. One that it refuses for this link is not in it. */
  const owedOn = (session: CoreSession): InstallRow[] =>
    rows
      .ofHost(session.hostId)
      .filter(
        (row) =>
          row.removed_at !== null ||
          row.uninstall_owed === 1 ||
          (row.desired !== 'removed' &&
            row.template_sha256 !== null &&
            row.owed_at !== null &&
            !renewals.isHeld(session, row)),
      );

  const nameOf = (owed: readonly InstallRow[]): string =>
    owed
      .map(({ install_id: id, generation, template_sha256: sha256 }) =>
        [id, generation, sha256, contents.problem(id)].join(':'),
      )
      .join(' ');

  /** Something here is not there, or the lease is to be given again. */
  function isDue(session: CoreSession): boolean {
    const { hostId } = session;
    const last = sync.get(hostId).reconciled_at;
    if (rows.ofHost(hostId).length === 0) return false;
    const owed = owedOn(session);
    if (rest.holds(session, nameOf(owed))) return false;
    if (last === null || clock.now() - last >= REPEAT_MS) return true;
    // The person chose another time, and the host may be alone again soon (R5165).
    if (leases.has(session) && leases.get(session) !== leaseOf(hostId)) return true;
    return owed.length > 0;
  }

  async function run(session: CoreSession, first: () => Promise<void>): Promise<void> {
    const lease = leaseOf(session.hostId);
    const { over, atLimit, asked } = await reconcile.run(session, first);
    leases.set(session, lease);
    // An answer can bring another wish, such as a pause. That one was not asked yet.
    const left = owedOn(session).filter((row) => asked.get(row.install_id) === row.generation);
    rest.after(session, atLimit ? null : nameOf(left));
    if (over.length === 0) return;
    want(session.hostId);
    await runs.pull(session, over);
  }

  const steps: ReconnectStep[] = [
    // After the logs, because a result is the last message of its run (§5.28 step 5).
    { number: 5, name: 'automation runs', run: (session) => runs.pull(session) },
  ];

  /** Koda leaves the host, and nothing works there any more (§5.23). */
  async function part(session: CoreSession): Promise<void> {
    if (rows.ofHost(session.hostId).length > 0) await run(session, () => Promise.resolve());
    await runs.pull(session);
  }

  return {
    ...{ steps, part },
    /** The record of each, for L18, which decides about them. */
    records: createRecords(deps, rows) satisfies Installs,
    /** The clock of the host minus this one, from the last answer. */
    ahead: reconcile.ahead,
    /** What a run is that the host began with an install (§4.6 rule 5). */
    of(hostId: string, installId: string, agentId: string): InstalledTemplate | undefined {
      const row = rows.get(installId);
      const given = row?.host_id === hostId ? rows.factsOf(row)?.given[agentId] : undefined;
      return row && given && { automationId: row.automation_id, ...given };
    },
    /** Of a run of the automation, which can be older than the install that is there now. */
    worker(hostId: string, rootRunId: string, agentId: string): InstalledTemplate | undefined {
      for (const row of rows.ofRun(hostId, rootRunId)) {
        const given = rows.factsOf(row)?.given[agentId];
        if (given) return { automationId: row.automation_id, ...given };
      }
      return undefined;
    },
    /** The host told how many runs of its automations have ended. */
    ended(session: CoreSession, head: number): void {
      const before = heads.get(session);
      heads.set(session, head);
      const { hostId } = session;
      const removed = () => rows.ofHost(hostId).some((row) => row.removed_at !== null);
      // The first one comes inside the steps, and those read all of them. But the last run of a
      // removed install can have ended since the host answered for it, and no other one tells (R5414).
      if (before === undefined ? !removed() : before === head) return;
      runs.pull(session).then(
        () => {
          if (!removed()) return;
          rest.wake(session);
          deps.deliver(hostId);
        },
        (error: unknown) => {
          const said = isKodaError(error) ? { code: error.code } : { error };
          logger[isKodaError(error) ? 'info' : 'error']('runs of a host come later', {
            hostId,
            ...said,
          });
        },
      );
    },
    idOf: (hostId: string, automationId: string): string | undefined => {
      const row = rows.newest(automationId);
      return row?.host_id === hostId && row.desired !== 'removed' ? row.install_id : undefined;
    },
    /** What goes into the installs may be another thing now. */
    changed: contents.changed,
    /** Before the policy, which has to name every agent of them (§5.28 step 2). */
    async prepare(session: CoreSession): Promise<void> {
      contents.changed();
      await contents.refresh(session.hostId);
      want(session.hostId);
    },
    reconcile: run,
    /** After a change. At a new link all of them are said again, whatever this side thinks. */
    async deliver(session: CoreSession, first: () => Promise<void>): Promise<void> {
      await prepare(session.hostId);
      await (isDue(session) ? run(session, first) : first());
    },
    removeAll: (tx: WriteTx, hostId: string, reason: 'autonomy-off' | 'host-archived') =>
      deps.work().removeAll(tx, hostId, reason),
    settle: (tx: WriteTx, hostId: string) => deps.work().lost(tx, hostId),
    start(): void {
      const look = () => {
        tick = clock.setTimer(HOUR, look);
        tellWaiting(deps, rows);
        for (const hostId of rows.hosts()) {
          const session = cores.current(hostId);
          if (session && isDue(session)) deps.deliver(hostId);
        }
      };
      look();
    },
    stop(): void {
      tick?.();
      rest.stop();
    },
  };
}
export type HostInstallsModule = ReturnType<typeof createInstalls>;
