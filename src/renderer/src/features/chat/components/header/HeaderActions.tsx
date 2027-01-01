import { usePageBar } from '@/shared/layout';
import { useChat } from '../chat-context';
import { JobsPopover } from '../jobs/JobsPopover';
import { ConversationMenu } from './ConversationMenu';
import { ConversationSearch } from './ConversationSearch';
import { MembersPopover } from './MembersPopover';

/** Right side of the header: members (channels), jobs, search and the menu. */
export function HeaderActions() {
  const { conversation } = useChat();
  // On a phone the members are in the panel, one press away.
  const bar = usePageBar() !== null;
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {conversation.kind === 'channel' && !bar ? <MembersPopover /> : null}
      <JobsPopover />
      <ConversationSearch />
      <ConversationMenu />
    </div>
  );
}
