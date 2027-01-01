import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { cn } from '@/shared/lib/cn';
import type { AgentNow } from '../lib/summary';

export interface TeammateProps {
  entry: AgentNow;
  /** Draw the record's mood instead of the live one (the fresh-workspace preview). */
  still?: boolean;
}

const moodText: Partial<Record<AgentNow['mood'], string>> = {
  waiting: 'font-medium text-warning',
  error: 'font-medium text-danger',
  success: 'text-success',
};

/** One teammate: the live mascot, its name, and what it does now or how it is. Opens its chat. */
export function Teammate({ entry, still = false }: TeammateProps) {
  const { t } = useTranslation('home');
  const { agent, mood, activity } = entry;
  const state = t(`agents.mood.${mood}`);
  // A state that wants the person goes before what the agent says that it does. A face at rest
  // already says that it rests.
  const line = moodText[mood] ? state : activity;

  return (
    <li className="flex min-w-25 flex-1 snap-start @3xl/home:min-w-0">
      <Link
        to={`/chat/dm-${agent.id}`}
        title={activity ? `${state} · ${activity}` : state}
        className="flex min-w-0 flex-1 flex-col items-center gap-1.5 rounded-xl px-0.5 pt-3 pb-2.5 text-center transition-colors duration-(--duration-fast) ease-out outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
      >
        <AgentAvatar
          agent={agent}
          mood={still ? mood : undefined}
          size={64}
          label={null}
          className="mb-0.5"
        />
        <span className="max-w-full truncate text-sm font-medium text-fg">{agent.name}</span>
        <span
          className={cn(
            line ? 'max-w-full truncate text-xs' : 'sr-only',
            moodText[mood] ?? 'text-fg-muted',
          )}
        >
          {line ?? state}
        </span>
      </Link>
    </li>
  );
}
