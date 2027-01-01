import { useRef } from 'react';
import { Presence } from '@/design-system/motion';
import { usePhone } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useChatColumn } from '../../lib/use-chat-column';
import { PendingRequestCard } from '../pending/PendingRequestCard';
import { Composer } from './Composer';
import { DockStack } from './DockStack';
import { QueuedMessages } from './QueuedMessages';
import { ReadOnlyNote } from './ReadOnlyNote';
import { RunBanner } from './RunBanner';

/**
 * Bottom of the chat column: the composer, over a fade. What waits above it (a request, the state of
 * the run, queued messages) floats over the conversation, which keeps its size and its place.
 */
export function ComposerDock() {
  const pending = useRef<HTMLDivElement>(null);
  const column = useChatColumn();
  const { own } = usePhone();
  return (
    <div className="relative z-10 shrink-0">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 -top-10 h-10 bg-linear-to-t from-canvas to-transparent"
      />
      <div className={cn('relative mx-auto w-full px-6 pb-4 max-md:px-4', column)}>
        <DockStack>
          <Presence>
            <PendingRequestCard ref={pending} />
          </Presence>
          <RunBanner />
          <QueuedMessages />
        </DockStack>
        {own?.canChat === false ? (
          <ReadOnlyNote />
        ) : (
          <Composer
            onFocusPending={() => {
              if (!pending.current) return false;
              pending.current.focus();
              return true;
            }}
          />
        )}
      </div>
    </div>
  );
}
