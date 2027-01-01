import { inBackground, isKodaError, KodaError } from '../../kernel';
import type { CoreSession, ReconnectStep } from '../link/ports';
import type { WriteTx } from '../../db';
import { createKeyedMutex } from '../../storage';
import type { Caller, HostOwedView, HostRow, LeaveReason } from '../registry';
import { createAbandon } from './abandon';
import { createBoot } from './boot';
import { readInstalls } from './installs';
import { createOptIn, type AutonomyInput } from './opt-in';
import type { AutonomyDeps } from './ports';
import { createSent } from './sent';
import { createStanding } from './standing';
import { createTelling } from './tell';
import { createAutonomyViews, type HostAutonomyStatus } from './views';

export type { AutonomyDeps, HostGrant, HostInstalls } from './ports';
export type { AutonomyInput } from './opt-in';
export type { BootAccess } from './boot';

/** Changes come in bursts, and the host needs only what is true after them. */
const SETTLE_MS = 500;
/** After an error with the link still up. A new link says everything again by itself. */
const AGAIN_MS = 60_000;

/** "Run on its own" from the side of the desktop (L24b §5.33). */
export function createAutonomy(deps: AutonomyDeps) {
  const { db, clock, rows, cores, vault, logger } = deps;
  const installs = readInstalls(db);
  const sent = createSent(db);
  const parts = { installs, sent };
  const boot = createBoot(deps, parts);
  const telling = createTelling(deps, { ...parts, boot });
  const views = createAutonomyViews(deps, { db, boot, ...parts });
  const standing = createStanding(deps, { installs, views });
  const optIn = createOptIn(deps, { sent });
  const giving = createAbandon(deps, { views, sent });
  const hasInstall = db.conn.prepare('select 1 from host_installs where host_id = ? limit 1');
  const quiesced = new Map<string, boolean>();
  let waiting: (() => void) | undefined;

  function local({ principal }: Pick<Caller, 'principal'>): void {
    if (principal !== 'local-desktop')
      throw new KodaError('rpc.forbidden', { params: { reason: 'local_only' } });
  }

  const again = new Map<string, () => void>();
  /** After the steps of a new link, which say the same things by themselves. */
  async function during(hostId: string, work: (session: CoreSession) => Promise<void>) {
    const session = cores.current(hostId);
    if (!session) return;
    again.get(hostId)?.();
    again.delete(hostId);
    try {
      await session.ready;
      await work(session);
    } catch (error) {
      if (!isKodaError(error)) throw error;
      logger.info('a host hears about its autonomy later', { hostId, code: error.code });
      // A person who took a permission back is not to wait for the next link (R5136).
      if (cores.current(hostId) !== session) return;
      again.set(
        hostId,
        clock.setTimer(AGAIN_MS, () => deliver(hostId)),
      );
    }
  }

  /** One after the other for each host, and what comes in while one waits is in it. */
  const turns = createKeyedMutex();
  const waits = new Set<string>();
  function deliver(hostId: string): void {
    if (waits.has(hostId) || !cores.current(hostId)) return;
    waits.add(hostId);
    inBackground(logger, 'the news of a host', () =>
      turns.run(hostId, () => {
        waits.delete(hostId);
        return during(hostId, telling.news);
      }),
    );
  }

  /** The person wants something else of an install. For that Koda asks for the host once. */
  function order(hostId: string): void {
    if (cores.current(hostId)) deliver(hostId);
    else deps.meet(hostId);
  }

  /** Something of Koda goes on there, or the host has not heard yet that it is over. */
  const isAwaited = (row: HostRow): boolean =>
    row.kind !== 'local' &&
    row.archived_at === null &&
    (hasInstall.get(row.id) !== undefined ||
      (row.autonomy === 'off' && sent.get(row.id) !== undefined) ||
      views.isOwed(views.owed(row)));

  const steps: ReconnectStep[] = [
    {
      ...{ number: 2, name: 'policy' },
      async run(session, hello) {
        quiesced.set(session.hostId, hello.quiesced);
        await telling.policy(session, hello);
      },
    },
    {
      ...{ number: 3, name: 'installs' },
      async run(session) {
        await telling.installs(session);
        // It heard what is wanted of each, and fires again (§5.22).
        quiesced.set(session.hostId, false);
      },
    },
  ];

  return {
    steps,
    /** A key that others could read stops the credentials there, and the link stays up. */
    problem: (hostId: string) =>
      vault.problem(hostId) === 'key_file_insecure' ? ('vault.key_file_insecure' as const) : null,
    owed: (row: HostRow) => views.owed(row),
    holds: (row: HostRow) => views.holds(row),
    keeps: (row: HostRow) => views.keeps(row),
    /** Koda is to leave the host. Its automations come back first, with what they did (§5.23). */
    leaving: (tx: WriteTx, hostId: string): void =>
      deps.installs.removeAll(tx, hostId, 'host-archived'),
    /** What Koda had there is gone (§5.23), and with it everything that was owed. */
    left(tx: WriteTx, hostId: string, reason: LeaveReason): void {
      const row = rows.get(hostId);
      // A host keeps its Koda for as long as that holds something (R5097).
      if (row.cleanup_pending || row.kind === 'local' || reason === 'mode_changed') return;
      deps.installs.settle(tx, hostId);
      // Another place there, with nothing of what this computer sent to the one before. It has no
      // Core either, so the person opts in again once there is one (R5139).
      if (reason === 'namespace_reset') vault.lost(tx, hostId);
      else vault.forget(tx, hostId);
      sent.set(tx, hostId, null);
      if (row.autonomy === 'on' || row.boot_service !== 'none')
        rows.update(tx, hostId, {
          ...{ autonomy: 'off', autonomy_device_path: false, boot_service: 'none' },
        });
    },
    isOn: (hostId: string) => rows.find(hostId)?.autonomy === 'on',
    installed: (hostId: string) => installs.of(hostId).length,
    lost: vault.lost,
    /** Rules, budgets or permissions may have changed (§5.33.7). */
    changed(): void {
      deps.installs.changed();
      waiting ??= clock.setTimer(SETTLE_MS, () => {
        waiting = undefined;
        for (const { id, autonomy } of rows.all()) if (autonomy === 'on') deliver(id);
      });
    },
    /** An install is to be another one, or gone. */
    deliver: order,
    /** The hosts to which a lost connection comes back by itself. */
    awaited: (): string[] =>
      rows
        .all()
        .filter(isAwaited)
        .map(({ id }) => id),
    standing,
    /** Ends the permissions that were given out for a host (§5.23). True for each that is over. */
    revoke: giving.revoke,
    stop(): void {
      waiting?.();
      for (const cancel of again.values()) cancel();
    },
    services: {
      async set(input: AutonomyInput, caller: Caller): Promise<void> {
        local(caller);
        const { id } = input;
        const row = rows.get(id);
        optIn.check(row, input);
        // Only a person who opts in again may give up a key that others could read (R5000).
        const rotateKey = input.enabled && vault.problem(id) === 'key_file_insecure';
        if (rotateKey && !cores.current(id)) throw new KodaError('host.offline');
        optIn.save(row, input, caller);
        if (input.enabled) {
          await turns.run(id, () =>
            during(id, async (session) => {
              await deps.room?.send(session);
              await telling.tell(session, { rotateKey });
              await vault.settle(session);
              await boot.settle(session);
            }),
          );
          return;
        }
        await giving.revoke(id, caller.signal);
        await turns.run(id, () =>
          during(id, async (session) => {
            await deps.room?.send(session);
            await telling.end(session);
          }),
        );
      },
      status: (id: string): HostAutonomyStatus => views.status(id, quiesced.get(id) ?? false),
      /** For this computer only: it names the folders of the host and its search path. */
      boot: boot.view,
      owed: (id?: string): HostOwedView[] => views.list(id),
      abandon(id: string, caller: Caller) {
        local(caller);
        return giving.abandon(id, caller);
      },
    },
  };
}
export type AutonomyModule = ReturnType<typeof createAutonomy>;
