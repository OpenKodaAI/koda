import { ChevronRight } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Button } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { ImageTaintContext } from '../blocks/media/RemoteImage';

interface HistoryFoldProps {
  label: string;
  messageIds?: string;
  children: ReactNode;
}

/** Old messages do not carry the session that wrote them. Never infer a clean origin from today's run. */
export function HistoryFold({ label, messageIds, children }: HistoryFoldProps) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="ghost"
        size="sm"
        className="self-center text-fg-muted"
        aria-expanded={expanded}
        aria-controls={id}
        data-folded-ids={messageIds}
        onClick={() => setExpanded((open) => !open)}
      >
        <ChevronRight
          aria-hidden
          strokeWidth={1.75}
          className={cn('size-4', expanded && 'rotate-90')}
        />
        {label}
      </Button>
      <div id={id} hidden={!expanded}>
        {expanded ? (
          <div className="flex flex-col gap-4 border-l border-line pl-4">
            <ImageTaintContext value="unknown">{children}</ImageTaintContext>
          </div>
        ) : null}
      </div>
    </div>
  );
}
