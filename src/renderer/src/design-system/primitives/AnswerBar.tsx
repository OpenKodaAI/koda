import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNarrowWindow } from '@/shared/hooks/use-window-width';
import { cn } from '@/shared/lib/cn';

export interface Answer {
  id: string;
  /** The `Button` that gives the answer. */
  button: ReactNode;
  /** The answer that most people give. */
  lead?: boolean;
  /** Goes beyond this one time ("Always allow"): behind "More options" where room is short. */
  lasting?: boolean;
}

export interface AnswerBarProps {
  answers: Answer[];
  /** Said before the lasting answers: what the person agrees to for later. */
  note?: ReactNode;
  className?: string;
}

const line = 'flex flex-wrap items-center gap-1.5 phone:gap-2 phone:*:h-control-lg phone:*:grow';

/**
 * The answers to a question. On a desk they are one row. In a narrow window two answers share a
 * line, with the one that most people give under the right thumb; of more, that one has a line of
 * its own; and the answers that last are one press away.
 */
export function AnswerBar({ answers, note, className }: AnswerBarProps) {
  const { t } = useTranslation();
  const narrow = useNarrowWindow();
  const [open, setOpen] = useState(false);
  const now = answers.filter((answer) => !answer.lasting);
  const later = answers.filter((answer) => answer.lasting);
  if (!narrow || now.length === 0)
    return (
      <div className={cn('flex flex-col gap-2', className)}>
        {note}
        <div className={line}>{answers.map(({ button }) => button)}</div>
      </div>
    );

  const lead = now.filter((answer) => answer.lead);
  const rest = now.filter((answer) => !answer.lead);
  const pair = now.length <= 2;
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {pair ? null : <div className={line}>{lead.map(({ button }) => button)}</div>}
      <div className={cn(line, pair && '*:flex-1')}>
        {(pair ? [...rest, ...lead] : rest).map(({ button }) => button)}
      </div>
      {later.length > 0 ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="touch-target relative flex h-6 items-center gap-1 self-center rounded-full px-2 text-xs text-fg-muted active:bg-hover"
          >
            {t('actions.moreOptions')}
            <ChevronDown
              strokeWidth={1.75}
              aria-hidden
              className={cn(
                'size-3.5 transition-transform duration-(--duration-base)',
                open && 'rotate-180',
              )}
            />
          </button>
          {open ? (
            <div className="flex flex-col gap-2">
              {note}
              <div className={line}>{later.map(({ button }) => button)}</div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
