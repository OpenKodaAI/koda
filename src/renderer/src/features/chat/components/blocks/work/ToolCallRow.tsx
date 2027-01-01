import { ChevronRight, CircleX } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FrameThumb } from '@/features/computer';
import type { ToolCall } from '@/domain';
import { Button } from '@/design-system/primitives';
import { Collapse, Shimmer } from '@/design-system/motion';
import { cn } from '@/shared/lib/cn';
import { useActivityDetail, useFold } from '../use-activity';
import { useBlocksT } from '../use-blocks-t';
import { ToolCallDetails } from './ToolCallDetails';
import { toolIcons } from './tool-icons';

export interface ToolCallRowProps {
  call: ToolCall;
}

/** `icon  Verb  target-in-mono        +6 −2`; rows with output or a record expand. */
export function ToolCallRow({ call }: ToolCallRowProps) {
  const { t } = useTranslation('computer');
  const { t: tb } = useBlocksT();
  const [details, setDetails] = useState(false);
  const Icon = toolIcons[call.kind];
  const failed = call.status === 'failed';
  const running = call.status === 'running';
  // A thought is a step without a call. A row that an agent wrote by itself has no step.
  const recorded = call.kind !== 'think' && call.id.startsWith('stp_');
  const expandable = Boolean(call.output ?? call.frame) || recorded;
  const thought = call.kind === 'think';
  // Verbose activity has what a step gave open. A step with nothing but its record stays a line.
  const verbose = useActivityDetail() === 'verbose';
  const [open, toggle] = useFold(verbose && Boolean(call.output ?? call.frame));

  const content = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center">
        {failed ? (
          <CircleX strokeWidth={1.75} className="size-3.5 text-danger" aria-hidden />
        ) : (
          <Icon
            strokeWidth={1.75}
            className={cn('size-3.5', running ? 'text-fg' : 'text-fg-muted')}
            aria-hidden
          />
        )}
      </span>
      <span className={cn('shrink-0 text-xs', failed ? 'text-danger' : 'text-fg-secondary')}>
        {running ? <Shimmer>{call.label}</Shimmer> : call.label}
      </span>
      {call.actionClass ? (
        <span className="shrink-0 text-xs text-fg-muted">{t(`class.${call.actionClass}`)}</span>
      ) : null}
      {/* The words of a thought stand below it when it is open, and not twice. */}
      {call.target && !(thought && open) ? (
        <span
          className={cn(
            'min-w-0 truncate font-mono text-xs',
            failed ? 'text-danger/80' : 'text-fg-muted',
          )}
        >
          {call.target}
        </span>
      ) : null}
      <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-3 font-mono text-xs tabular">
        {call.added ? <span className="text-success">+{call.added}</span> : null}
        {call.removed ? <span className="text-danger">−{call.removed}</span> : null}
        {expandable ? (
          <ChevronRight
            strokeWidth={1.75}
            aria-hidden
            className={cn(
              'size-3.5 text-fg-faint transition-transform duration-(--duration-base) group-hover/row:text-fg-muted',
              open && 'rotate-90',
            )}
          />
        ) : null}
      </span>
    </>
  );

  const rowClass =
    'group/row flex h-6 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-xs';

  return (
    <li>
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className={cn(rowClass, 'transition-colors duration-(--duration-fast) hover:bg-hover')}
        >
          {content}
        </button>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
      <Collapse open={open}>
        {open && call.frame ? (
          <div className="mx-1.5 mt-0.5 mb-1.5">
            <FrameThumb blobId={call.frame} />
          </div>
        ) : null}
        {call.output ? (
          <pre
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable text must be reachable by keyboard
            tabIndex={0}
            aria-label={call.label}
            className={cn(
              'mx-1.5 mt-0.5 mb-1.5 max-h-48 overflow-auto text-xs leading-5 whitespace-pre-wrap',
              thought ? 'pl-6 font-sans' : 'rounded-md bg-inset px-3 py-2 font-mono',
              failed ? 'text-danger' : 'text-fg-secondary',
            )}
          >
            {call.output}
          </pre>
        ) : null}
        {recorded ? (
          <Button
            size="sm"
            variant="ghost"
            className="mb-1.5 ml-1.5"
            aria-label={tb('call.detailsOf', {
              label: `${call.label} ${call.target ?? ''}`.trim(),
            })}
            onClick={() => setDetails(true)}
          >
            {tb('call.details')}
          </Button>
        ) : null}
      </Collapse>
      {details ? <ToolCallDetails call={call} close={() => setDetails(false)} /> : null}
    </li>
  );
}
