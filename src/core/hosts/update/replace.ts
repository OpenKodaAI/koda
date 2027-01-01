import { PORTABLE_ACK_VERSION } from '@koda/contracts/host-meta';
import { publishEvent } from '../../db';
import { asKodaError, KodaError, type KodaErrorCode } from '../../kernel';
import type { InstallHost } from '../install';
import type { HostLink } from '../ports';
import { hostChanged } from '../registry/records';
import type { HostRow } from '../registry/rows';
import type { createIdle, Turn } from './idle';
import type { OnStep } from '../jobs';
import type { CoreUpdateDeps } from './ports';
import { nextCoreState, type CoreEvent } from './state';

/** Brings this desktop's version of the Core to a host, and lets it take over (L24b §5.13). */

export function createCoreRecords(deps: Pick<CoreUpdateDeps, 'db' | 'rows' | 'feed'>) {
  const { db, rows } = deps;
  /** The next state of the host, with what else is known now. Nothing when neither changes. */
  return function move(
    hostId: string,
    event: CoreEvent,
    more: Partial<Pick<HostRow, 'core_version' | 'last_error'>> = {},
  ): void {
    db.write((tx) => {
      const row = rows.find(hostId);
      if (!row) return;
      const patch = { core_state: nextCoreState(row.core_state, event) ?? row.core_state, ...more };
      const names = Object.keys(patch) as (keyof typeof patch)[];
      if (names.every((name) => patch[name] === row[name])) return;
      rows.update(tx, hostId, patch);
      hostChanged(deps, tx, hostId);
    });
  };
}
export type MoveCore = ReturnType<typeof createCoreRecords>;

/** What a person can do something about stays on the host until the next try. */
const FAILURES: ReadonlySet<KodaErrorCode> = new Set<KodaErrorCode>([
  'host.install_failed',
  'host.disk_full',
  'host.unsupported_platform',
  'host.portable_ack_required',
  'host.core_newer',
]);

export interface CoreJob extends Turn {
  /** What the person read about the `portable` bundle. */
  portableAckVersion?: number | undefined;
  /** A new key for the link goes with it. */
  key: boolean;
  principal: 'system' | 'local-desktop';
}

export function createReplace(
  deps: CoreUpdateDeps,
  parts: {
    move: MoveCore;
    idle: ReturnType<typeof createIdle>;
    /** Hosts whose Core is changed right now: nobody links with it, and nobody starts it. */
    changing: Set<string>;
  },
) {
  const { rows, installer, cores, version, logger } = deps;
  const { move, idle, changing } = parts;

  async function back(link: HostLink, host: InstallHost, before: string): Promise<void> {
    const { hostId } = link;
    const signal = new AbortController().signal;
    try {
      await installer.recordVersion(host, before, signal);
      await deps.start(link, before, signal);
    } catch (error) {
      logger.warn('the version before does not start either', { hostId, before, error });
    }
  }

  /**
   * A bundle that runs on the Node of the host goes there after a person read what that means. The
   * yes is not written down: the installation that it led to is the record (L24b §5.29).
   */
  async function agreed(
    host: InstallHost,
    job: CoreJob,
    before: string | null,
    signal: AbortSignal,
  ): Promise<void> {
    if (host.target !== 'portable' || job.portableAckVersion === PORTABLE_ACK_VERSION) return;
    if (before === null || !(await installer.runsOnOwnNode(host, signal)))
      throw new KodaError('host.portable_ack_required');
  }

  /** The old one stops, the new one starts. When it does not, the old one is started again. */
  async function change(
    link: HostLink,
    job: CoreJob,
    before: string | null,
    host: InstallHost,
    step: OnStep,
    signal: AbortSignal,
  ): Promise<void> {
    const { hostId } = link;
    step('stop', null);
    await installer.stopCore(host, signal);
    if (job.key || rows.get(hostId).core_link_token_secret === null) {
      step('place', null);
      await installer.placeKey(host, deps.issueKey(hostId), signal);
    }
    step('start', null);
    // The name goes first, so that no other desktop takes the files for old ones.
    await installer.recordVersion(host, version, signal);
    try {
      await deps.start(link, version, signal);
    } catch (error) {
      if (before !== null && before !== version && !signal.aborted) await back(link, host, before);
      throw error;
    }
    await installer.pruneCores(host, signal).catch((error: unknown) => {
      logger.warn('old versions stay on a host', { hostId, error });
    });
  }

  function placed(link: HostLink, principal: CoreJob['principal'], before: string | null): void {
    const { hostId } = link;
    deps.db.write((tx) => {
      const row = rows.get(hostId);
      if (row.namespace !== link.namespace) throw new KodaError('host.offline');
      const { last_error: error } = row;
      rows.update(tx, hostId, {
        core_state: 'installed',
        core_version: version,
        last_error: error && FAILURES.has(error) ? null : error,
      });
      const name = before === null ? 'host.core_installed' : 'host.core_updated';
      const entity = { entityKind: 'host', entityId: hostId };
      publishEvent(deps, tx, name, principal, { hostId: row.id, version }, entity);
      hostChanged(deps, tx, hostId);
    });
  }

  return async function replace(
    hostId: string,
    job: CoreJob,
    step: OnStep,
    ended: AbortSignal,
  ): Promise<void> {
    const link = deps.links.current(hostId) ?? (await deps.links.need(hostId, ended));
    const lost = new AbortController();
    void link.lost.then(() => lost.abort());
    const signal = AbortSignal.any([ended, lost.signal]);
    const { core_version: before } = rows.get(hostId);
    const differs = () => (cores.frozen(hostId) ? 'incompatible' : 'differs');
    try {
      const works = before !== null && (await idle.works(hostId));
      move(hostId, before === null ? 'install' : works ? differs() : 'update');
      const host = await deps.open(link, signal);
      await agreed(host, job, before, signal);
      await installer.ensureCore(host, version, { signal, onStep: step });
      if (before !== null)
        await idle.free(hostId, job, { step, waits: () => move(hostId, differs()) }, signal);
      changing.add(hostId);
      cores.renew(hostId);
      move(hostId, 'update');
      await change(link, job, before, host, step, signal);
      placed(link, job.principal, before);
    } catch (error) {
      const why = lost.signal.aborted ? new KodaError('host.offline') : asKodaError(error);
      // The card names a Node that is missing there. "Not supported" would say another thing.
      const told = FAILURES.has(why.code) && why.messageRef.params?.['node'] === undefined;
      const failed = told ? { last_error: why.code } : {};
      // Nothing was tried yet when only the answer of the person is missing.
      const cut = signal.aborted || why.code === 'host.portable_ack_required';
      if (before !== null) move(hostId, 'kept', failed);
      else move(hostId, cut ? 'cut' : 'failed', failed);
      throw why;
    } finally {
      changing.delete(hostId);
      cores.renew(hostId);
    }
  };
}
