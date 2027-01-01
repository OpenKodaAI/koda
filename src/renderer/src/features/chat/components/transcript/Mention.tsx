import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Tooltip } from '@/design-system/primitives';
import { useChat } from '../chat-context';
import { ChatMention } from '../mention/ChatMention';

export interface MentionProps {
  agentId: string;
  /** Fallback text (`@Name`) when the agent is unknown. */
  children: ReactNode;
}

/** `@Nova` in a message: the agent's tiny mascot and name, opening its chat or page. */
export function Mention({ agentId, children }: MentionProps) {
  const { t } = useTranslation('chat');
  const { agentById, agentHref } = useChat();
  const agent = agentById(agentId);
  if (!agent) return <span className="text-info">{children}</span>;
  const href = agentHref(agentId);
  if (!href) return <ChatMention agent={agent} />;
  const label = t(href.startsWith('/chat/') ? 'agent.openChat' : 'agent.openPage', {
    name: agent.name,
  });
  return (
    <Tooltip content={label}>
      <Link
        to={href}
        aria-label={label}
        className="rounded-xs underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-line-strong focus-visible:outline-none"
      >
        <ChatMention agent={agent} />
      </Link>
    </Tooltip>
  );
}
