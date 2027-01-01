import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { cn } from '@/shared/lib/cn';
import { useChat } from '../chat-context';

export interface AgentLinkProps {
  agentId: string;
  name: string;
  children: ReactNode;
  /**
   * `name` is the focusable link ("Open chat with Nova"); `avatar` repeats it for the pointer only
   * (out of the tab order and hidden from assistive tech, so each agent is announced once).
   */
  variant?: 'name' | 'avatar';
  className?: string;
}

/**
 * An agent's name or avatar that opens the agent's direct chat (or its page when it has none).
 * Plain content inside the agent's own chat.
 */
export function AgentLink({
  agentId,
  name,
  children,
  variant = 'name',
  className,
}: AgentLinkProps) {
  const { t } = useTranslation('chat');
  const { agentHref } = useChat();
  const href = agentHref(agentId);
  if (!href) return <span className={className}>{children}</span>;

  if (variant === 'avatar') {
    return (
      <Link
        to={href}
        tabIndex={-1}
        aria-hidden
        className={cn(
          'block rounded-full transition-transform duration-(--duration-fast) ease-out hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0',
          className,
        )}
      >
        {children}
      </Link>
    );
  }
  return (
    <Link
      to={href}
      aria-label={t(href.startsWith('/chat/') ? 'agent.openChat' : 'agent.openPage', { name })}
      className={cn('rounded-xs decoration-fg-muted underline-offset-2 hover:underline', className)}
    >
      {children}
    </Link>
  );
}
