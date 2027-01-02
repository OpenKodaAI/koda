import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Tooltip } from '@/design-system/primitives';
import { useChat } from '../chat-context';
import { ChatMention } from '../mention/ChatMention';

export interface MentionProps {
  /** The id of an agent or of a `ChatReference`. */
  id: string;
  /** Fallback text (`@Name`) when nothing has the id any more. */
  children: ReactNode;
}

/** `@Nova` or `@Gmail` in a message: its mascot or logo and its name, opening its chat or page. */
export function Mention({ id, children }: MentionProps) {
  const { t } = useTranslation('chat');
  const { agentById, agentHref, references } = useChat();
  const reference = references.find((one) => one.id === id);
  const target = reference ?? agentById(id);
  if (!target) return <span className="text-info">{children}</span>;
  const href = reference ? reference.href : agentHref(id);
  if (!href) return <ChatMention target={target} />;
  const label = reference
    ? t(`mention.${reference.reference}`, {
        name: reference.label ?? reference.name,
        title: reference.detail,
      })
    : t(href.startsWith('/chat/') ? 'agent.openChat' : 'agent.openPage', { name: target.name });
  return (
    <Tooltip content={label}>
      <Link
        to={href}
        aria-label={label}
        className="rounded-xs underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-line-strong focus-visible:outline-none"
      >
        <ChatMention target={target} />
      </Link>
    </Tooltip>
  );
}
