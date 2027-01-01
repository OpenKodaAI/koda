import { ChevronRight } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Collapse, Shimmer } from '@/design-system/motion';
import { formatDuration } from '@/shared/lib/format';
import { cn } from '@/shared/lib/cn';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { toolIcons } from './tool-icons';
import { ToolCallRow } from './ToolCallRow';
import { WorkResult } from './WorkResult';
import { useElapsed } from './use-elapsed';

export interface WorkBlockProps {
  block: BlockOf<'work'>;
  warning?: ReactNode;
}

/**
 * Reasoning and tool calls folded into one quiet line: "Worked for 38s", the tools it used, the lines it
 * changed and what failed. While running
 * the icon of the step stands beside "Working for 6s · Reading checkout.ts". The agent itself shows
 * once, at the head of its message.
 */
export function WorkBlock({ block, warning }: WorkBlockProps) {
  const { t } = useBlocksT();
  const running = block.status === 'running';
  const [open, setOpen] = useState(false);
  const seconds = useElapsed(block.durationSeconds, running);
  const current = running
    ? ([...block.calls].reverse().find((call) => call.status === 'running') ?? block.calls.at(-1))
    : undefined;
  const StepIcon = toolIcons[current?.kind ?? 'think'];
  const duration = formatDuration(seconds);

  return (
    <div className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="group -ml-1 flex h-6 w-fit max-w-full min-w-0 items-center gap-1.5 rounded-md px-1 text-xs text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg-secondary"
      >
        {running ? (
          <>
            <StepIcon strokeWidth={1.75} aria-hidden className="size-3.5 shrink-0" />
            <Shimmer className="shrink-0 font-medium">{t('work.working', { duration })}</Shimmer>
            {current && !open ? (
              <span className="flex min-w-0 items-center gap-1">
                <span aria-hidden>·</span>
                <span className="shrink-0 text-fg-muted">{current.label}</span>
                {current.target ? (
                  <span className="truncate font-mono text-fg-muted">{current.target}</span>
                ) : null}
              </span>
            ) : null}
          </>
        ) : (
          <>
            <span className="shrink-0">{t('work.worked', { duration })}</span>
            <WorkResult calls={block.calls} />
          </>
        )}
        <ChevronRight
          strokeWidth={1.75}
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 text-fg-faint transition-transform duration-(--duration-base) group-hover:text-fg-muted',
            open && 'rotate-90',
          )}
        />
      </button>
      <Collapse open={open}>
        {warning}
        <ol className="mt-1 mb-1 ml-1 flex flex-col border-l border-line pl-2">
          {block.calls.map((call) => (
            <ToolCallRow key={call.id} call={call} />
          ))}
        </ol>
      </Collapse>
    </div>
  );
}
