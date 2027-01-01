import { useEffect, useRef } from 'react';
import { cn } from '@/shared/lib/cn';
import { classifyLogLine, type LogTone } from '../lib/log';

const tones: Record<LogTone, string> = {
  error: 'text-danger',
  success: 'text-success',
  warning: 'text-warning',
  command: 'text-info',
  muted: 'text-fg-muted',
  plain: 'text-fg-secondary',
};

export interface LogViewProps {
  lines: string[];
  /** Animates new lines in as they arrive (the view always stays pinned to the tail). */
  follow?: boolean;
  className?: string;
  label?: string;
}

/** Mono log with line numbers, ANSI-like colors and highlighted error lines. */
export function LogView({ lines, follow = false, className, label }: LogViewProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [lines.length]);

  return (
    <div
      ref={ref}
      role="log"
      aria-label={label}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable logs must be keyboard-scrollable
      tabIndex={0}
      className={cn(
        'overflow-auto rounded-lg bg-inset py-2 font-mono text-xs leading-5',
        className,
      )}
    >
      <div className="w-max min-w-full">
        {lines.map((line, index) => {
          const tone = classifyLogLine(line);
          return (
            <div
              key={index}
              className={cn(
                'flex pr-4',
                tone === 'error' && 'bg-danger-soft',
                index === lines.length - 1 && follow && 'animate-fade-up',
              )}
            >
              <span className="w-10 shrink-0 pr-3 text-right text-fg-muted tabular select-none">
                {index + 1}
              </span>
              <span className={cn('whitespace-pre', tones[tone])}>{line || ' '}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
