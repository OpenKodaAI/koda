import type { ElementType, ReactNode } from 'react';

export interface PhoneScreenProps {
  icon: ReactNode;
  title: string;
  /** The element of the title, when something else needs it for a name. */
  heading?: ElementType;
  description?: ReactNode;
  children?: ReactNode;
}

/** One of the few screens that a phone shows without the app: a sign, a sentence, what to do. */
export function PhoneScreen({
  icon,
  title,
  heading: Heading = 'h1',
  description,
  children,
}: PhoneScreenProps) {
  return (
    <main className="flex h-full flex-col overflow-y-auto bg-canvas">
      <div className="m-auto flex w-full max-w-sm animate-fade-up flex-col items-center gap-6 px-6 py-12 text-center">
        <span
          aria-hidden
          className="flex size-14 items-center justify-center rounded-xl border border-line bg-surface text-fg-secondary [&_svg]:size-6"
        >
          {icon}
        </span>
        <div className="flex flex-col gap-2">
          <Heading className="text-xl font-semibold text-fg">{title}</Heading>
          {description ? <p className="text-base text-fg-muted">{description}</p> : null}
        </div>
        {children}
      </div>
    </main>
  );
}
