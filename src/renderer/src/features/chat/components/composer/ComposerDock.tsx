import { useRef } from 'react';
import { Presence } from '@/design-system/motion';
import { usePhone } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useChatColumn } from '../../lib/use-chat-column';
import { PendingRequestCard } from '../pending/PendingRequestCard';
import { Composer } from './Composer';
import { QueuedMessages } from './QueuedMessages';
import { ReadOnlyNote } from './ReadOnlyNote';
import { RunBanner } from './RunBanner';

/** Bottom of the chat column: pending request card, queued messages and the composer, over a fade. */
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
      <div className={cn('mx-auto flex w-full flex-col gap-2 px-6 pb-4', column)}>
        <Presence>
          <PendingRequestCard ref={pending} />
        </Presence>
        <RunBanner />
        <QueuedMessages />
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
