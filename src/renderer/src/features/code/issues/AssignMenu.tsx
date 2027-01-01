import { Bot, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AgentAvatar } from '@/design-system/mascots';
import { Button, Menu, MenuItem, MenuLabel } from '@/design-system/primitives';
import { useAgents } from '../hooks/use-agents';
import { roleLabel } from '@/shared/lib/role-label';

export interface AssignMenuProps {
  loading: boolean;
  disabled?: boolean;
  onAssign: (agentId: string) => void;
}

/** "Assign to agent" with the team to pick from. */
export function AssignMenu({ loading, disabled, onAssign }: AssignMenuProps) {
  const { t } = useTranslation('code');
  const { list } = useAgents();
  return (
    <Menu
      align="end"
      side="top"
      contentClassName="w-64"
      trigger={
        <Button
          variant="primary"
          icon={<Bot strokeWidth={1.75} />}
          iconRight={<ChevronDown strokeWidth={1.75} />}
          loading={loading}
          disabled={disabled || !list.length}
        >
          {t('issues.assign')}
        </Button>
      }
    >
      <MenuLabel>{t('issues.assignHint')}</MenuLabel>
      {list.map((agent) => (
        <MenuItem
          key={agent.id}
          icon={
            <AgentAvatar agent={agent} size="sm" showStatus={false} animated={false} label={null} />
          }
          onSelect={() => onAssign(agent.id)}
        >
          <span className="flex-1">{agent.name}</span>
          <span className="text-xs text-fg-muted">{roleLabel(agent.role)}</span>
        </MenuItem>
      ))}
    </Menu>
  );
}
