import type { ElementType, ReactNode } from 'react';
import type { AgentMood } from '@/domain';
import { kodaMascot, Mascot } from '@/design-system/mascots';

export interface PhoneScreenProps {
  /** How Koda looks at it: glad, asleep, waiting. */
  mood?: AgentMood;
  title: string;
  /** The element of the title, when something else needs it for a name. */
  heading?: ElementType;
  description?: ReactNode;
  children?: ReactNode;
  /** What to do, full width, where the thumb is. */
  actions?: ReactNode;
}

/** One of the few screens that a phone shows without the app: Koda, a sentence, what to do. */
export function PhoneScreen({
  mood = 'idle',
  title,
  heading: Heading = 'h1',
  description,
  children,
  actions,
}: PhoneScreenProps) {
  return (
    <main className="flex h-full flex-col overflow-y-auto bg-canvas pt-[env(safe-area-inset-top)]">
      <div className="m-auto flex w-full max-w-sm animate-fade-up flex-col items-center gap-6 px-6 py-8 text-center">
        <span aria-hidden>
          <Mascot spec={kodaMascot} mood={mood} size={112} />
        </span>
        <div className="flex flex-col gap-2">
          <Heading className="text-2xl font-semibold tracking-tight text-fg">{title}</Heading>
          {description ? <p className="text-base text-fg-muted">{description}</p> : null}
        </div>
        {children}
      </div>
      {actions ? (
        <div className="mx-auto flex w-full max-w-sm shrink-0 flex-col gap-2 px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          {actions}
        </div>
      ) : null}
    </main>
  );
}
