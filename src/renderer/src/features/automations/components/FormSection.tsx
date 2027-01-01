import type { ReactNode } from 'react';

export interface FormSectionProps {
  title: ReactNode;
  /** What is chosen in this step: the trigger, the mascot of the agent, the place of the result. */
  mark: ReactNode;
  children: ReactNode;
}

/** One step of an automation on its line: When, Who, What, Where, each with what is chosen in it. */
export function FormSection({ title, mark, children }: FormSectionProps) {
  return (
    <section className="group/step relative flex flex-col gap-3 pb-8 pl-12 last-of-type:pb-0">
      <span
        aria-hidden
        className="absolute top-9 bottom-1 left-[17px] w-px bg-line group-last-of-type/step:hidden"
      />
      <h3 className="flex min-h-9 items-center text-sm font-medium text-fg">
        <span
          aria-hidden
          className="absolute top-0 left-0 flex size-9 items-center justify-center rounded-full border border-line bg-surface text-fg-secondary [&_svg:not(.km)]:size-4"
        >
          {mark}
        </span>
        {title}
      </h3>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </section>
  );
}
