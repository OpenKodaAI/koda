import type { ReactNode } from 'react';
import type { StatusModel } from '../hooks/use-status-model';
import type { StatusItemId } from '../lib/overflow';
import { AgentsItem } from './AgentsItem';
import { BranchItem } from './BranchItem';
import { HostsItem } from './HostsItem';
import { KillSwitchItem } from './KillSwitchItem';
import { MemoryItem } from './MemoryItem';
import { NeedsYouItem } from './NeedsYouItem';
import { NotificationsItem } from './NotificationsItem';
import { PortsItem } from './PortsItem';
import { RemoteItem } from './RemoteItem';
import { SyncItem } from './SyncItem';
import { TerminalsItem } from './TerminalsItem';
import { TodayItem } from './TodayItem';

export interface StatusEntry {
  id: StatusItemId;
  render: (measure?: boolean) => ReactNode;
}

/** Activity items shown after the usage chips. */
export function centerEntries({ status, running, agents }: StatusModel): StatusEntry[] {
  const needsYou = status?.needsYou ?? 0;
  return [
    {
      id: 'agents',
      render: (measure) => (
        <AgentsItem running={running} count={status?.runningAgents ?? null} measure={measure} />
      ),
    },
    ...(needsYou > 0
      ? [
          {
            id: 'needsYou' as const,
            render: (measure?: boolean) => (
              <NeedsYouItem count={needsYou} agents={agents} measure={measure} />
            ),
          },
        ]
      : []),
  ];
}

/** Environment items on the right, in display order. What does not exist here is left out. */
export function rightEntries(model: StatusModel): StatusEntry[] {
  const { status, agents, now } = model;
  if (!status) return [];
  const { branch, worktreeId, ci, terminals, ports, hostsOnline, hostsTotal, sync } = status;
  const entries: (StatusEntry | false)[] = [
    {
      id: 'today',
      render: (measure) => <TodayItem status={status} now={now} measure={measure} />,
    },
    branch !== undefined && {
      id: 'branch',
      render: (measure) => (
        <BranchItem worktreeId={worktreeId} branch={branch} ci={ci} measure={measure} />
      ),
    },
    // `null`: nothing here serves terminals. Zero is a count, and the popover says there are none.
    terminals !== null && {
      id: 'terminals',
      render: (measure) => <TerminalsItem count={terminals} measure={measure} />,
    },
    // `null` is "not measured": the item says so. An empty list is "no ports": nothing to show.
    (ports === null || ports.length > 0) && {
      id: 'ports',
      render: (measure) => <PortsItem ports={ports} measure={measure} />,
    },
    {
      id: 'memory',
      render: (measure) => (
        <MemoryItem
          sample={status}
          now={now}
          open={model.memoryOpen}
          onOpenChange={model.setMemoryOpen}
          measure={measure}
        />
      ),
    },
    hostsOnline !== null &&
      hostsTotal !== null && {
        id: 'hosts',
        render: (measure) => (
          <HostsItem
            online={hostsOnline}
            total={hostsTotal}
            autonomous={status.autonomousHosts}
            now={now}
            measure={measure}
          />
        ),
      },
    status.remote?.enabled === true && {
      id: 'remote',
      render: (measure) => <RemoteItem remote={status.remote} now={now} measure={measure} />,
    },
    sync !== 'none' && {
      id: 'sync',
      render: (measure) => (
        <SyncItem sync={sync} detail={status.syncDetail} now={now} measure={measure} />
      ),
    },
    {
      id: 'notifications',
      render: (measure) => (
        <NotificationsItem
          unread={status.notificationsUnread}
          agents={agents}
          now={now}
          measure={measure}
        />
      ),
    },
    {
      id: 'killSwitch',
      render: (measure) => (
        <KillSwitchItem guardrails={status.guardrails} agents={agents} measure={measure} />
      ),
    },
  ];
  return entries.filter((entry): entry is StatusEntry => entry !== false);
}
