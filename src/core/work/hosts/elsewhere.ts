import type { HostInstall } from '@koda/contracts/entities/automations';
import { KodaError, toIso } from '../../kernel';
import type { Elsewhere } from '../automations';
import type { Moves } from './installs';
import type { Notes } from './notes';
import type { HostSeam, Install } from './ports';

/** The answers that `core/work/automations` asks for while a host fires (L18 §5.13.3, §5.13.4). */

const iso = (at: number | null) => (at === null ? null : toIso(at));

export function installView(install: Install): HostInstall {
  return {
    hostId: install.hostId as HostInstall['hostId'],
    state: install.state,
    revInstalled: install.revInstalled,
    revWanted: install.rev,
    desktopFires: install.desktopFires,
    lastHostRunAt: iso(install.lastHostRunAt),
    desired: install.desired,
    ...(install.reason === null ? {} : { desiredReason: install.reason }),
    ...(install.observed === null
      ? {}
      : {
          observed: {
            pausedReason: install.observed.pausedReason.slice(0, 64),
            at: toIso(install.observed.at),
          },
        }),
    controlOwed: install.controlOwed,
    ...(install.owedSince === null ? {} : { owedSince: toIso(install.owedSince) }),
    ...(install.error === null ? {} : { error: install.error as HostInstall['error'] & {} }),
    lastSyncAt: iso(install.lastReconciledAt),
    leaseEndsAt: iso(install.leaseUntil),
  };
}

/** What an install looks like when no record of it is left. */
export const goneView = (hostId: string, rev: number): HostInstall => ({
  hostId: hostId as HostInstall['hostId'],
  state: 'desktop',
  revInstalled: null,
  revWanted: rev,
  desktopFires: true,
  lastHostRunAt: null,
  desired: 'removed',
  desiredReason: 'user',
  controlOwed: false,
  lastSyncAt: null,
});

export function createElsewhere(deps: { seam: HostSeam; notes: Notes; moves: Moves }): Elsewhere {
  const { seam, notes, moves } = deps;
  const awayFrom = (id: string) => {
    const install = seam.installs.of(id);
    return moves.away(install) ? install : undefined;
  };
  return {
    fires(id, eventSeq) {
      const install = awayFrom(id);
      if (eventSeq === undefined) return install !== undefined;
      const note = notes.get(id);
      if (!note) return install !== undefined;
      // What was stored before it left is this computer's, whenever it is read.
      const stays = [[note.leftAt, note.backAt ?? Infinity] as const, ...(note.before ?? [])];
      return stays.some(([leftAt, backAt]) => eventSeq > leftAt && eventSeq <= backAt);
    },
    changed(tx, id, op) {
      if (op === 'delete') moves.remove(tx, id, 'automation-deleted');
      else moves.follow(tx, id);
    },
    start(id, cause) {
      const install = awayFrom(id);
      if (!install || !seam.host(install.hostId)?.linked)
        return Promise.reject(new KodaError('host.offline'));
      return seam.runNow(install.hostId, id, cause);
    },
    view(id) {
      const install = seam.installs.of(id);
      return install ? { hostInstall: installView(install) } : {};
    },
    webhook(id) {
      const url = awayFrom(id)?.webhookUrl;
      return url ? { url, reachability: 'host' } : undefined;
    },
  };
}
