import type { ReactNode } from 'react';
import { Collapse, Shimmer } from '@/design-system/motion';
import { formatDuration } from '@/shared/lib/format';
import { QuietLine } from '../QuietLine';
import type { BlockOf } from '../types';
import { useActivityDetail, useFold } from '../use-activity';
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
 * changed and what failed. While running the icon of the step stands beside "Working for 6s · Reading
 * checkout.ts". The agent itself shows once, at the head of its message. Compact activity leaves the
 * tools and the files out of the line, and verbose activity has every step open.
 */
export function WorkBlock({ block, warning }: WorkBlockProps) {
  const { t } = useBlocksT();
  const detail = useActivityDetail();
  const compact = detail === 'compact';
  const [open, toggle] = useFold(detail === 'verbose');
  const running = block.status === 'running';
  const seconds = useElapsed(block.durationSeconds, running);
  const current = running
    ? ([...block.calls].reverse().find((call) => call.status === 'running') ?? block.calls.at(-1))
    : undefined;
  const StepIcon = toolIcons[current?.kind ?? 'think'];
  const duration = formatDuration(seconds);

  return (
    <div className="flex min-w-0 flex-col">
      <QuietLine open={open} onToggle={toggle}>
        {running ? (
          <>
            <StepIcon strokeWidth={1.75} aria-hidden />
            <Shimmer className="shrink-0 font-medium">{t('work.working', { duration })}</Shimmer>
            {current && !open ? (
              <span className="flex min-w-0 items-center gap-1">
                <span aria-hidden>·</span>
                <span className="shrink-0 text-fg-muted">{current.label}</span>
                {current.target && !compact ? (
                  <span className="truncate font-mono text-fg-muted">{current.target}</span>
                ) : null}
              </span>
            ) : null}
          </>
        ) : (
          <>
            <span className="shrink-0">{t('work.worked', { duration })}</span>
            <WorkResult calls={block.calls} tools={!compact} />
          </>
        )}
      </QuietLine>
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
