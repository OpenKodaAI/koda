import { Zap } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import type { Agent, Task, TaskEvent } from '@/domain';
import { Avatar, Button } from '@/design-system/primitives';
import { AgentAvatar } from '@/design-system/mascots';
import { listItem, useVariants } from '@/design-system/motion';
import { useTaskEvents } from '@/services';
import { cn } from '@/shared/lib/cn';
import { parseEvent } from '../lib/history';
import { undoMove } from '../store/task-commands';
import { HistoryLine } from './HistoryLine';
import { MentionText } from './MentionText';

export interface TaskActivityProps {
  task: Pick<Task, 'id' | 'events'>;
  agents: Map<string, Agent>;
  userName: string;
}

/**
 * Timeline of what happened, oldest first: changes inline, comments as quiet bubbles (with
 * mentions), and moves made by a workflow rule marked with a small automation glyph and the event
 * that caused them. The Core sends the newest entries; older ones load on request.
 */
export function TaskActivity({ task, agents, userName }: TaskActivityProps) {
  const { t } = useTranslation('tasks');
  const history = useTaskEvents(task.id);
  const newest = history.status === 'ready' ? history.items : task.events;
  const events = useMemo(() => [...newest].reverse(), [newest]);

  return (
    <>
      {history.hasMore ? (
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          disabled={history.refetching}
          onClick={() => void history.fetchNext()}
        >
          {t('activity.older')}
        </Button>
      ) : null}
      <ol className="relative flex flex-col gap-3 before:absolute before:top-2 before:bottom-2 before:left-[9px] before:w-px before:bg-line">
        <AnimatePresence initial={false}>
          {events.map((event) => (
            <Entry key={event.id} event={event} agents={agents} userName={userName} />
          ))}
        </AnimatePresence>
      </ol>
    </>
  );
}

interface EntryProps {
  event: TaskEvent;
  agents: Map<string, Agent>;
  userName: string;
}

function Entry({ event, agents, userName }: EntryProps) {
  const { t } = useTranslation('tasks');
  const dates = useDates();
  const variants = useVariants(listItem);
  const { actor } = event;
  const agent = actor.kind === 'agent' ? agents.get(actor.agentId) : undefined;
  const parsed = parseEvent(event);
  const auto = Boolean(event.via) && parsed.kind !== 'comment';
  const name = {
    user: userName,
    external: actor.kind === 'external' ? actor.name : '',
    system: t('activity.koda'),
    agent: agent?.name ?? t('activity.formerAgent'),
  }[actor.kind];

  return (
    <motion.li
      variants={variants}
      initial="hidden"
      animate="visible"
      className="relative flex gap-2.5"
    >
      <span className="relative z-10 flex size-5 shrink-0 items-center justify-center rounded-full bg-overlay">
        {auto ? (
          <Zap strokeWidth={1.75} className="size-3 text-fg-muted" aria-hidden />
        ) : agent ? (
          <AgentAvatar agent={agent} size="sm" showStatus={false} animated={false} />
        ) : (
          <Avatar name={name} size="sm" />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-px">
        <p className="text-xs text-fg-muted">
          {auto ? (
            <span className="sr-only">{t('activity.automatic')} </span>
          ) : (
            <span className="font-medium text-fg-secondary">{name} </span>
          )}
          {parsed.kind === 'comment' ? null : (
            <span>
              <HistoryLine event={parsed} auto={auto} agents={agents} />
            </span>
          )}
          {event.via ? (
            <>
              <span className="text-fg-faint"> · </span>
              <span>{t(`via.${event.via}`)}</span>
            </>
          ) : null}
          <span className="text-fg-faint"> · </span>
          <time dateTime={event.at} className="tabular">
            {dates.relative(event.at, new Date())}
          </time>
          {event.undoable ? (
            <Button
              size="xs"
              variant="ghost"
              className="ml-1"
              onClick={() => void undoMove(event.id)}
            >
              {t('automation.undo')}
            </Button>
          ) : null}
        </p>
        {parsed.kind === 'comment' ? (
          <p
            className={cn(
              'rounded-lg px-2.5 py-1.5 text-sm break-words whitespace-pre-wrap text-fg',
              actor.kind === 'user' ? 'bg-selected' : 'bg-surface',
            )}
          >
            {/* A name written in the other tracker mentions nobody (L17 §5.11). */}
            {actor.kind === 'external' ? (
              parsed.text
            ) : (
              <MentionText text={parsed.text} agents={[...agents.values()]} />
            )}
          </p>
        ) : null}
      </div>
    </motion.li>
  );
}
