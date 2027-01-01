import * as z from 'zod';
import { CredentialRefSchema } from '@koda/contracts/link/shared';
import { asKodaError, type CancelTimer } from '../../kernel';
import type { AutonomyDeps } from './ports';

/**
 * The credentials of what this host does alone (L24b §5.33.3): of the runs that it started, and of
 * the listener and the poller of each install. They come from the vault and only for the automation
 * that the entry names. Until every one is here, a run waits as it does for a desktop that has not
 * lent them yet. The token of a grant ends before many runs do, so it is renewed in time.
 */

const Refs = z.array(z.object({ ref: CredentialRefSchema }));
/** Also the workers of such a run: they work for the same automation, with a bundle of their own. */
const WAITING = `select l.run_id as runId, i.automation_id as automationId,
    json_extract(l.bundle_json, '$.credentialRefs') as refs
  from link_runs l join runs r on r.id = l.run_id
    join link_runs root on root.run_id = r.root_run_id
    join link_installs i on i.install_id = root.install_id
  where root.kind = 'autonomous' and l.bundle_json is not null
    and r.status not in ('completed', 'failed', 'cancelled')`;
/** Before its end, so no call goes out with a token that ends on the way. */
const EARLY_MS = 60_000;
const LONGEST_MS = 86_400_000;

interface Borrower {
  /** The name of the share in memory. */
  id: string;
  runId?: string;
  automationId: string;
  refs: readonly string[];
}

export function createLending(
  deps: Pick<AutonomyDeps, 'db' | 'clock' | 'vault' | 'held' | 'refresh' | 'logger' | 'installs'>,
) {
  const { clock, vault, held, logger } = deps;
  const waiting = deps.db.conn.prepare<[], { runId: string; automationId: string; refs: string }>(
    WAITING,
  );
  /** One question for each grant, however many runs want it: a refresh token works once. */
  const asking = new Map<string, Promise<boolean>>();
  /** When a value that was lent ends, by borrower and reference. */
  const ends = new Map<string, Map<string, number>>();
  let cancel: CancelTimer = () => undefined;
  let stopped = false;

  function renew(ref: string): Promise<boolean> {
    const under = asking.get(ref);
    if (under) return under;
    const grant = vault.grant(ref);
    if (!grant) return Promise.resolve(false);
    const work = deps
      .refresh(grant)
      .then((next) => {
        vault.refreshed(ref, next);
        return true;
      })
      .catch((error: unknown) => {
        logger.warn('a grant of this host could not be renewed', {
          grantId: grant.grantId,
          code: asKodaError(error).code,
        });
        return false;
      })
      .finally(() => asking.delete(ref));
    asking.set(ref, work);
    return work;
  }

  function borrowers(): Borrower[] {
    return [
      ...waiting.all().map(({ runId, automationId, refs }) => ({
        ...{ id: runId, runId, automationId },
        refs: Refs.parse(JSON.parse(refs)).map(({ ref }) => ref),
      })),
      ...deps.installs.standing().map(({ installId, ...rest }) => ({
        id: `install:${installId}`,
        ...rest,
      })),
    ];
  }

  const soon = (id: string, ref: string) =>
    (ends.get(id)?.get(ref) ?? Infinity) <= clock.now() + EARLY_MS;

  /** What is there goes to the borrower. The rest has to be renewed first. */
  function give({ id, runId, automationId }: Borrower, refs: readonly string[]): string[] {
    const { values, stale } = vault.use({ runId, automationId, refs });
    if (!values.length) return stale;
    held.lend(id, values);
    const mine = ends.get(id) ?? new Map<string, number>();
    for (const { ref, expiresAt } of values)
      if (expiresAt === undefined) mine.delete(ref);
      else mine.set(ref, expiresAt);
    ends.set(id, mine);
    return stale;
  }

  async function lend(borrower: Borrower): Promise<void> {
    const missing = borrower.refs.filter(
      (ref) => !held.has(borrower.id, ref) || soon(borrower.id, ref),
    );
    if (missing.length === 0) return;
    const stale = give(borrower, missing);
    const renewed = await Promise.all(stale.map(renew));
    const again = stale.filter((_, at) => renewed[at]);
    if (again.length && !stopped) give(borrower, again);
  }

  function all(only?: string): void {
    if (stopped) return;
    const now = borrowers();
    const names = new Set(now.map(({ id }) => id));
    // A run gives its share back when it ends. An install that is gone has nobody else to do it.
    for (const id of [...ends.keys()]) if (!names.has(id)) ends.delete(id);
    for (const id of shares) if (!names.has(id)) release(id);
    const work = now
      .filter(({ id }) => only === undefined || id === only)
      .map((borrower) => {
        if (borrower.runId === undefined) shares.add(borrower.id);
        return lend(borrower).catch((error: unknown) =>
          logger.warn('nobody lent what an automation of this host needs', {
            borrower: borrower.id,
            code: asKodaError(error).code,
          }),
        );
      });
    void Promise.all(work).then(wait);
  }

  /** Shares of installs. */
  const shares = new Set<string>();
  function release(id: string): void {
    shares.delete(id);
    held.drop(id);
  }

  function wait(): void {
    cancel();
    if (stopped) return;
    const next = Math.min(...[...ends.values()].flatMap((mine) => [...mine.values()]));
    if (!Number.isFinite(next)) return;
    const ms = Math.max(next - EARLY_MS - clock.now(), EARLY_MS / 2);
    cancel = clock.setTimer(Math.min(ms, LONGEST_MS), () => all());
  }

  return {
    lend: (runId: string) => all(runId),
    /** After entries arrived, and at a start: what was lent before is gone with the process. */
    retry: () => all(),
    stop() {
      stopped = true;
      cancel();
    },
  };
}
export type Lending = ReturnType<typeof createLending>;
