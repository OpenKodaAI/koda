import type { HostInstall } from '@koda/contracts/entities/automations';
import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import type { HostAutonomyStatus, HostOwedView } from '@koda/contracts/views/hosts';
import type { MockHosts } from '../hosts/state';
import { fail, type MockKernel } from '../kernel';
import type { MockAutomations, StoredAutomation } from './state';

/**
 * The copies of automations that hosts keep (L18 §5.13, L24b §4.8). The mock host does what it is
 * told as soon as it hears it, and it hears nothing while its link is down.
 */

/** So that a person sees an order on its way. */
const HEARS_MS = 400;
const DAY = 86_400_000;
type Patch = Partial<HostInstall>;

export class MockInstalls {
  private readonly coming = new Set<string>();

  constructor(
    private readonly kernel: MockKernel,
    private readonly hosts: MockHosts,
    private readonly automations: MockAutomations,
  ) {
    hosts.onChanged((id) => this.look(id));
  }

  ofHost(hostId: string): StoredAutomation[] {
    return [...this.automations.rows.values()].filter((row) => row.install?.hostId === hostId);
  }

  /** What the host has not heard yet arrives soon after its link is there. */
  private look(hostId: string): void {
    const isDue = () =>
      this.hosts.rows.get(hostId)?.link.state === 'online' &&
      this.ofHost(hostId).some(({ install }) => install?.controlOwed);
    if (this.coming.has(hostId) || !isDue()) return;
    this.coming.add(hostId);
    this.kernel.timers.setTimeout(() => {
      this.coming.delete(hostId);
      if (isDue()) for (const row of this.ofHost(hostId)) this.hear(row);
    }, HEARS_MS);
  }

  private hear(row: StoredAutomation): void {
    const { install } = row;
    if (!install?.controlOwed) return;
    const host = this.hosts.get(install.hostId);
    if (install.desired === 'removed') {
      this.automations.edit(row, { install: undefined, installId: undefined });
    } else {
      const { owedSince: _since, ...rest } = install;
      const days = host.maxOfflineDays;
      this.automations.edit(row, {
        install: {
          ...rest,
          ...{ state: 'installed', revInstalled: install.revWanted, desktopFires: false },
          ...{ controlOwed: false, lastSyncAt: this.kernel.iso() },
          leaseEndsAt:
            days === null ? null : new Date(this.kernel.now() + days * DAY).toISOString(),
        },
      });
    }
    this.hosts.changed(host.id);
  }

  private order(row: StoredAutomation, patch: Patch): void {
    const { install } = row;
    if (!install) return;
    this.automations.edit(row, {
      install: {
        ...install,
        ...patch,
        controlOwed: true,
        owedSince: install.owedSince ?? this.kernel.iso(),
      },
    });
    this.hosts.changed(install.hostId);
  }

  install(row: StoredAutomation, hostId: string): void {
    this.automations.edit(row, {
      installId: this.kernel.newId('ins').slice(4),
      install: {
        ...{ hostId: hostId as HostInstall['hostId'], state: 'installing', desired: 'installed' },
        ...{ revInstalled: null, revWanted: 1, desktopFires: false, controlOwed: false },
        ...{ lastHostRunAt: null, lastSyncAt: null },
      },
    });
    this.order(row, {});
  }

  /** Something of the automation is another thing now, or it was turned off or on. */
  follow(row: StoredAutomation, isNew = false): void {
    const { install } = row;
    if (!install || install.desired === 'removed') return;
    const desired = row.enabled ? 'installed' : 'paused';
    if (!isNew && desired === install.desired) return;
    const { desiredReason: _reason, ...rest } = install;
    row.install = rest;
    this.order(row, {
      desired,
      ...(row.enabled ? {} : { desiredReason: row.pausedReason ?? 'user' }),
      ...(isNew ? { revWanted: install.revWanted + 1 } : {}),
    });
  }

  remove(row: StoredAutomation, desiredReason = 'user'): void {
    const { install } = row;
    if (!install || install.desired === 'removed') fail('automation.not_installed');
    this.order(row, { state: 'uninstall_owed', desired: 'removed', desiredReason });
  }

  removeAll(hostId: string, reason: string): void {
    for (const row of this.ofHost(hostId))
      if (row.install?.desired !== 'removed') this.remove(row, reason);
  }

  /** This computer fires it at once, and the host may do so too until it hears of it. */
  takeOver(row: StoredAutomation): void {
    if (!row.install) fail('automation.not_installed');
    this.order(row, {
      ...{ state: 'desktop', desktopFires: true },
      ...{ desired: 'removed', desiredReason: 'taken_over' },
    });
  }

  /** Nobody will ever hear from that host again. */
  forget(hostId: string): void {
    for (const row of this.ofHost(hostId))
      this.automations.edit(row, { install: undefined, installId: undefined });
  }

  status(hostId: string): HostAutonomyStatus['installs'] {
    return this.ofHost(hostId).flatMap(({ id, name, install, installId }) =>
      install && installId
        ? [
            {
              ...{ installId, automationId: id, name },
              ...{ state: install.state, desired: install.desired },
              ...(install.desiredReason ? { desiredReason: install.desiredReason } : {}),
              ...{ revWanted: install.revWanted, revInstalled: install.revInstalled },
              uninstallOwed: install.desired === 'removed',
              leaseUntil: install.leaseEndsAt ?? null,
            },
          ]
        : [],
    );
  }

  /** What the status bar says of the hosts that go on by themselves (L22 §5.8). */
  standing(): StatusSnapshotEntity['autonomousHosts'] {
    return this.hosts
      .used()
      .filter(({ autonomyOn }) => autonomyOn)
      .map((host) => {
        const all = this.ofHost(host.id);
        const seen = all.map(({ install }) => install?.leaseEndsAt ?? null)[0] ?? null;
        return {
          ...{ hostId: host.id, name: host.name },
          state: host.link.state === 'online' ? 'linked' : 'running-on-its-own',
          installed: all.filter(({ install }) => install?.desired === 'installed').length,
          ...{ lastSyncAt: host.lastSeenAt ?? null, leaseEndsAt: seen },
        };
      });
  }

  /** And of what they have not heard yet. */
  waiting(): StatusSnapshotEntity['guardrails']['owedOnHosts'] {
    return this.hosts.used().flatMap(({ id: hostId, name }) => {
      const { uninstalls, pausesOwed, controlsOwed } = this.owed(hostId);
      const counts = { uninstall: uninstalls.length, pause: pausesOwed, control: controlsOwed };
      return (['uninstall', 'pause', 'control'] as const)
        .filter((what) => counts[what] > 0)
        .map((what) => ({ hostId, name, what, count: counts[what] }));
    });
  }

  owed(hostId: string): Pick<HostOwedView, 'uninstalls' | 'pausesOwed' | 'controlsOwed'> {
    const waiting = this.ofHost(hostId).filter(({ install }) => install?.controlOwed);
    const wants = (desired: HostInstall['desired']) =>
      waiting.filter(({ install }) => install?.desired === desired);
    return {
      uninstalls: wants('removed').map(({ id, name }) => ({ automationId: id, name })),
      pausesOwed: wants('paused').length,
      controlsOwed: wants('installed').filter(({ install }) => install?.revInstalled !== null)
        .length,
    };
  }
}
