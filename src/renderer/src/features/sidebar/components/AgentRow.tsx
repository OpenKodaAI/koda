import type { Agent } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { useRowDrop } from '../hooks/use-drop';
import { isUnder, useSidebarNav } from '../hooks/use-sidebar-nav';
import type { SidebarSectionState } from '../lib/sidebar-model';
import { RowMenu } from './RowMenu';
import { SidebarRow } from './SidebarRow';
import { roleLabel } from '@/shared/lib/role-label';

export interface AgentRowProps {
  agent: Agent;
  section: SidebarSectionState;
  index: number;
  isLast: boolean;
}

/** Row pointing at an agent's home page: avatar, name and role. Status lives on the avatar. */
export function AgentRow({ agent, section, index, isLast }: AgentRowProps) {
  const { go, pathname } = useSidebarNav();
  const drop = useRowDrop(section, index);
  const href = `/agents/${agent.id}`;
  const rowKey = `agent:${agent.id}`;

  return (
    <SidebarRow
      dragKey={rowKey}
      active={isUnder(pathname, href)}
      className="h-11 gap-2.5 pl-1.5"
      onActivate={(event) => go(href, event)}
      lineBefore={drop.lineBefore}
      lineAfter={isLast && drop.lineAfter}
      onDragOver={drop.onDragOver}
      onDrop={drop.onDrop}
      menu={
        <RowMenu
          rowKey={rowKey}
          itemRef={{ kind: 'agent', agentId: agent.id }}
          name={agent.name}
          href={href}
          sectionId={section.id}
        />
      }
    >
      <AgentAvatar agent={agent} size="md" ringClassName="ring-frame" label={null} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{agent.name}</span>
        <span className="truncate text-xs text-fg-muted">{roleLabel(agent.role)}</span>
      </span>
    </SidebarRow>
  );
}
