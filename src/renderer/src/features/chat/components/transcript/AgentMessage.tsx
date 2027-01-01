import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { AgentAvatar } from '@/design-system/mascots';
import type { Agent, AgentMood, Message } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { AgentBlocks } from './AgentBlocks';
import { AgentLink } from './AgentLink';
import { MessageToolbar } from './MessageToolbar';
import { ReactionBar } from './ReactionBar';
import { ReplyReference } from './ReplyReference';
import { ThinkingLine } from './ThinkingLine';
import { useTapFocus } from './use-tap-focus';
import { VersionSwitcher } from './VersionSwitcher';
import { roleLabel } from '@/shared/lib/role-label';

/** Moods worth animating: the agent is doing something right now. */
const live: AgentMood[] = ['thinking', 'working', 'speaking', 'waiting', 'error'];

export interface AgentMessageProps {
  message: Message;
  agent?: Agent;
  /** First message of a group: avatar, name and time. */
  showHeader: boolean;
  /** Mood of the group's avatar. */
  mood: AgentMood;
  streaming: boolean;
  /** Nothing in the message says what the agent does now, so a line says that it thinks. */
  pondering?: boolean;
}

/**
 * An agent's message: the mascot (in its current mood) in a 56px gutter, then name and time, then
 * the blocks as open content. Follow-ups in the same group show their time in the gutter on hover. On
 * a phone there is no gutter: the blocks have the whole width under the mascot and the name.
 */
export const AgentMessage = memo(function AgentMessage({
  message,
  agent,
  showHeader,
  mood,
  streaming,
  pondering = false,
}: AgentMessageProps) {
  const { t } = useTranslation('chat');
  const dates = useDates();
  const tap = useTapFocus();
  const [earlier, setEarlier] = useState<Message>();
  const shown = earlier ?? message;
  const time = dates.time(message.createdAt);
  const name = agent?.name ?? t('transcript.unknownAgent');
  const animated = live.includes(mood);

  return (
    <article
      data-message-id={message.id}
      {...tap}
      aria-label={t('transcript.messageFrom', { name, time })}
      aria-busy={streaming || undefined}
      className={cn(
        'group/message relative -mx-3 rounded-xl px-3 transition-colors duration-(--duration-fast) outline-none hover:bg-hover/40',
        showHeader ? 'pt-2 pb-1.5' : 'py-1.5',
      )}
    >
      {message.replyToId ? (
        <div className="pl-14 max-md:pl-0">
          <ReplyReference messageId={message.replyToId} />
        </div>
      ) : null}
      <div className="flex max-md:flex-col">
        <div
          className={cn(
            'flex w-14 shrink-0 justify-start max-md:absolute',
            !showHeader && 'max-md:hidden',
          )}
        >
          {showHeader && agent ? (
            <AgentLink agentId={agent.id} name={agent.name} variant="avatar" className="-mt-0.5">
              <AgentAvatar
                agent={agent}
                mood={mood}
                size="lg"
                showStatus={animated}
                animated={animated}
                label={null}
              />
            </AgentLink>
          ) : (
            <time
              dateTime={message.createdAt}
              className="w-11 pt-0.5 text-right text-2xs text-fg-muted tabular opacity-0 transition-opacity duration-(--duration-fast) group-hover/message:opacity-100"
            >
              {time.replace(/\s?[AP]M$/i, '')}
            </time>
          )}
        </div>
        <div className="min-w-0 flex-1">
          {showHeader ? (
            <div className="flex h-5 items-baseline gap-2 max-md:h-11 max-md:items-center max-md:pl-14">
              {agent ? (
                <AgentLink
                  agentId={agent.id}
                  name={agent.name}
                  className="shrink-0 text-sm font-medium text-fg"
                >
                  {name}
                </AgentLink>
              ) : (
                <span className="shrink-0 text-sm font-medium text-fg">{name}</span>
              )}
              <span className="min-w-0 truncate text-xs text-fg-muted">
                {agent?.role ? `${roleLabel(agent.role)} · ` : null}
                <time dateTime={message.createdAt} className="tabular">
                  {time}
                </time>
              </span>
            </div>
          ) : null}
          <AgentBlocks
            key={shown.id}
            message={shown}
            agent={agent}
            streaming={streaming && !earlier}
            past={earlier !== undefined}
            className={cn('empty:hidden', showHeader && 'mt-1.5')}
          />
          {pondering && !earlier ? (
            <div className={message.blocks.length > 0 ? 'mt-3' : showHeader ? 'mt-1.5' : undefined}>
              <ThinkingLine name={name} />
            </div>
          ) : null}
          {message.versionOf && !streaming ? (
            <VersionSwitcher
              message={message}
              shown={shown}
              onShow={(version) => setEarlier(version.id === message.id ? undefined : version)}
            />
          ) : null}
          {earlier ? null : <ReactionBar message={message} />}
        </div>
      </div>
      {!streaming && !earlier ? <MessageToolbar message={message} /> : null}
    </article>
  );
});
