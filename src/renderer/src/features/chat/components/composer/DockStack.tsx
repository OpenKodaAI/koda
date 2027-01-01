import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** The height that the floating rows cover, on the chat (`data-chat-view`): see `Transcript`. */
const COVER = '--dock-cover';

/**
 * The rows over the composer. They lie on the conversation and take no room in it: nothing moves when
 * one comes or goes. The transcript keeps an empty strip that one row fits in; when more lies there,
 * it reads `--dock-cover` and lets the person scroll that much further.
 */
export function DockStack({ children }: { children: ReactNode }) {
  const stack = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = stack.current;
    const view = element?.closest<HTMLElement>('[data-chat-view]');
    if (!element || !view) return;
    const measure = () => view.style.setProperty(COVER, `${element.offsetHeight}px`);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => {
      observer.disconnect();
      view.style.removeProperty(COVER);
    };
  }, []);

  return (
    <div
      ref={stack}
      className="pointer-events-none absolute inset-x-6 bottom-full flex flex-col gap-1.5 *:pointer-events-auto max-md:inset-x-4 [&:has(>*)]:pb-2"
    >
      {children}
    </div>
  );
}
