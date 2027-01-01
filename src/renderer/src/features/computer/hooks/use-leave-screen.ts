import { useEffect, useEffectEvent, type RefObject } from 'react';

/** Calls `onLeave` once the element, or the whole window, is out of sight. */
export function useLeaveScreen(
  ref: RefObject<Element | null>,
  watching: boolean,
  onLeave: () => void,
): void {
  const leave = useEffectEvent(onLeave);
  useEffect(() => {
    const element = ref.current;
    if (!watching || !element) return;
    const hidden = () => {
      if (document.visibilityState === 'hidden') leave();
    };
    document.addEventListener('visibilitychange', hidden);
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver((entries) => {
            if (entries.at(-1)?.isIntersecting === false) leave();
          });
    observer?.observe(element);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      observer?.disconnect();
    };
  }, [ref, watching]);
}
