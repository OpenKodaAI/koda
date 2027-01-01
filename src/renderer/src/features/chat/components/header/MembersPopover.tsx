import { Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { Button, Popover, Tag } from '@/design-system/primitives';
import { useChat } from '../chat-context';
import { AgentActivityLine } from './AgentActivityLine';
import { roleLabel } from '@/shared/lib/role-label';

/** Channel members with their role and what they're doing. */
export function MembersPopover() {
  const { t } = useTranslation('chat');
  const { members, conversation, agentHref } = useChat();
  return (
    <Popover
      align="end"
      className="w-72 p-1.5"
      trigger={
        <Button
          variant="ghost"
          size="md"
          icon={<Users strokeWidth={1.75} />}
          aria-label={t('header.members', { count: members.length })}
        >
          <span className="tabular">{members.length}</span>
        </Button>
      }
    >
      <p className="px-2 pt-1 pb-1.5 text-2xs font-medium text-fg-muted">
        {t('header.members', { count: members.length })}
      </p>
      {members.map((agent) => (
        <Link
          key={agent.id}
          to={agentHref(agent.id) ?? `/agents/${agent.id}`}
          className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-hover"
        >
          <span className="sr-only">{t('agent.openChatPrefix')}</span>
          <AgentAvatar agent={agent} size="md" ringClassName="ring-overlay" label={null} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-1.5 text-sm font-medium text-fg">
              {agent.name}
              {agent.id === conversation.leadAgentId ? (
                <Tag size="sm">{t('header.lead')}</Tag>
              ) : null}
            </span>
            <AgentActivityLine
              agent={agent}
              fallback={() => roleLabel(agent.role)}
              className="text-xs text-fg-muted"
            />
          </span>
        </Link>
      ))}
    </Popover>
  );
}
