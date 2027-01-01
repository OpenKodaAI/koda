import { Crown, Ellipsis, UserMinus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { IconButton, Menu, MenuItem, Tag } from '@/design-system/primitives';
import type { Agent } from '@/domain';
import { useAgentView } from '@/services';
import { useChat } from '../chat-context';
import { AgentActivityLine } from '../header/AgentActivityLine';

interface MemberRowProps {
  id: string;
  /** Undefined for a member that the list of agents does not have: an archived one keeps its row. */
  agent: Agent | undefined;
  lead: boolean;
  onLead?: () => void;
  onRemove?: (name: string) => void;
}

export function MemberRow({ agent, ...props }: MemberRowProps) {
  return agent ? <Row agent={agent} {...props} /> : <ArchivedRow {...props} />;
}

/** It answers nothing until it is back, and it cannot lead (L19 §5.1). */
function ArchivedRow(props: Omit<MemberRowProps, 'agent'>) {
  const { data } = useAgentView(props.id);
  return data ? <Row agent={data} archived {...props} /> : null;
}

function Row({
  agent,
  lead,
  archived = false,
  onLead,
  onRemove,
}: MemberRowProps & { agent: Agent; archived?: boolean }) {
  const { t } = useTranslation('chat');
  const { agentHref } = useChat();
  // The Core refuses to remove the lead: another one leads first.
  const menu = !lead && (onLead || onRemove);
  return (
    <div className="group flex items-center rounded-md hover:bg-hover">
      <Link
        to={(archived ? undefined : agentHref(agent.id)) ?? `/agents/${agent.id}`}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-1.5"
      >
        <span className="sr-only">{t('agent.openChatPrefix')}</span>
        <AgentAvatar agent={agent} size="md" ringClassName="ring-surface" label={null} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5 text-sm font-medium text-fg">
            <span className="truncate">{agent.name}</span>
            {lead ? <Tag size="sm">{t('header.lead')}</Tag> : null}
            {archived ? <Tag size="sm">{t('channel.archived')}</Tag> : null}
          </span>
          {archived ? (
            <span className="text-xs text-fg-muted">{t('channel.archivedHint')}</span>
          ) : (
            <AgentActivityLine
              agent={agent}
              fallback={(mood) => t(`common:mood.${mood}`)}
              className="text-xs text-fg-muted"
            />
          )}
        </span>
      </Link>
      {menu ? (
        <Menu
          align="end"
          trigger={
            <IconButton size="sm" label={t('channel.actions', { name: agent.name })}>
              <Ellipsis strokeWidth={1.75} />
            </IconButton>
          }
        >
          {onLead && !archived ? (
            <MenuItem icon={<Crown strokeWidth={1.75} />} onSelect={onLead}>
              {t('channel.makeLead')}
            </MenuItem>
          ) : null}
          {onRemove ? (
            <MenuItem
              icon={<UserMinus strokeWidth={1.75} />}
              tone="danger"
              onSelect={() => onRemove(agent.name)}
            >
              {t('channel.remove')}
            </MenuItem>
          ) : null}
        </Menu>
      ) : null}
    </div>
  );
}
