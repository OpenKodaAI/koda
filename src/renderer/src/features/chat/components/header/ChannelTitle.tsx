import { AgentStack } from '@/design-system/mascots';
import { Tag } from '@/design-system/primitives';
import { useChat } from '../chat-context';
import { StatusLine } from './StatusLine';
import { useLiveStatus } from './use-live-status';

/** Stacked member avatars, #name and topic. */
export function ChannelTitle() {
  const { conversation, members } = useChat();
  const status = useLiveStatus();
  return (
    <>
      <AgentStack agents={members} size="sm" max={4} />
      <h1 className="shrink-0 text-base font-medium text-fg">
        <span className="text-fg-muted">#</span>
        {conversation.title}
      </h1>
      {conversation.tag ? (
        <span className="hidden min-w-0 truncate @sm:block">
          <Tag>{conversation.tag}</Tag>
        </span>
      ) : null}
      {status.live ? <StatusLine line={status.line} live /> : null}
    </>
  );
}
