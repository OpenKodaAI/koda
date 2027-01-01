import { useEffect, useRef, type ReactNode } from 'react';

export interface StepHeadingProps {
  title: ReactNode;
}

/**
 * Title of a creation step. When the step arrives after the focused control went away (Generate,
 * a template), focus moves here so keyboard and screen reader users keep their place.
 */
export function StepHeading({ title }: StepHeadingProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) heading.current?.focus({ preventScroll: true });
  }, []);

  return (
    <h2
      ref={heading}
      tabIndex={-1}
      className="mb-6 text-xl font-semibold tracking-tight outline-none"
    >
      {title}
    </h2>
  );
}
