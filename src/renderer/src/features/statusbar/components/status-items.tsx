import type { ReactNode } from 'react';
import type { StatusModel } from '../hooks/use-status-model';
import type { StatusItemId } from '../lib/overflow';
import { AgentsItem } from './AgentsItem';
import { BranchItem } from './BranchItem';
import { HostsItem } from './HostsItem';
import { KillSwitchItem } from './KillSwitchItem';
import { MemoryItem } from './MemoryItem';
import { NeedsYouItem } from './NeedsYouItem';
import { PortsItem } from './PortsItem';
import { RemoteItem } from './RemoteItem';
import { SyncItem } from './SyncItem';
import { SystemItem } from './SystemItem';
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

const shown = (entries: (StatusEntry | false)[]) =>
  entries.filter((entry): entry is StatusEntry => entry !== false);

/** What stays in sight on the right: the day, the branch, the machine and the kill switch. */
export function rightEntries(model: StatusModel): StatusEntry[] {
  const { status, agents, now } = model;
  if (!status) return [];
  const { branch, worktreeId, ci } = status;
  return shown([
    branch !== undefined && {
      id: 'branch',
      render: (measure) => (
        <BranchItem worktreeId={worktreeId} branch={branch} ci={ci} measure={measure} />
      ),
    },
    {
      id: 'today',
      render: (measure) => <TodayItem status={status} now={now} measure={measure} />,
    },
    {
      id: 'system',
      render: (measure) => (
        <SystemItem
          entries={systemEntries(model)}
          attention={needsLook(status)}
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
  ]);
}

/** A device that cannot connect, a job that fails or a host that stopped is worth the dot. */
function needsLook(status: NonNullable<StatusModel['status']>): boolean {
  return (
    status.remote?.state === 'error' ||
    status.sync === 'offline' ||
    status.syncDetail.failing > 0 ||
    status.autonomousHosts.some(({ state }) => state === 'paused-envelope')
  );
}

/** The rows of the System popover, in order. What does not exist here is left out. */
export function systemEntries(model: StatusModel): StatusEntry[] {
  const { status, now } = model;
  if (!status) return [];
  const { terminals, ports, hostsOnline, hostsTotal, sync } = status;
  return shown([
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
  ]);
}
