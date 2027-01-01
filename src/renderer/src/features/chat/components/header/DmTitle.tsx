import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { Tag } from '@/design-system/primitives';
import { usePageBar } from '@/shared/layout';
import { useChat } from '../chat-context';
import { StatusLine } from './StatusLine';
import { useLiveStatus } from './use-live-status';
import { roleLabel } from '@/shared/lib/role-label';

/** Agent avatar, name, role tag and live activity. */
export function DmTitle() {
  const { lead, conversation } = useChat();
  const status = useLiveStatus();
  const bar = usePageBar() !== null;
  if (!lead) return <h1 className="truncate text-base font-medium">{conversation.title}</h1>;
  const role = roleLabel(conversation.tag ?? lead.role);
  if (bar)
    return (
      <>
        <AgentAvatar agent={lead} mood={status.mood} size="md" label={null} />
        <Link to={`/agents/${lead.id}`} className="flex min-w-0 flex-1 flex-col outline-none">
          <h1 className="truncate text-base leading-tight font-medium text-fg">{lead.name}</h1>
          <span className="truncate text-2xs text-fg-muted">{status.line ?? role}</span>
        </Link>
      </>
    );
  return (
    <>
      <AgentAvatar agent={lead} mood={status.mood} size="md" label={null} />
      <Link
        to={`/agents/${lead.id}`}
        className="shrink-0 rounded-sm text-base font-medium text-fg hover:underline hover:underline-offset-4"
      >
        <h1>{lead.name}</h1>
      </Link>
      <Tag>{role}</Tag>
      <StatusLine line={status.line} live={status.live} />
    </>
  );
}
