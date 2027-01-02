import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { GuideBridge, GuideView } from '@/domain';
import { usePreferences } from '@/shared/preferences';
import { GuideCard } from './GuideCard';

declare global {
  interface Window {
    kodaGuide?: GuideBridge;
  }
}

/** The tokens read the theme and the motion from `<html>`, and the mascot from the preferences. */
function dress(view: GuideView): void {
  const html = document.documentElement;
  html.lang = view.locale;
  html.dataset['platform'] = 'mac';
  html.dataset['theme'] = view.theme;
  html.dataset['motion'] = view.still ? 'reduced' : 'full';
  const now = usePreferences.getState();
  if (now.reduceMotion !== view.still || now.theme !== view.theme)
    usePreferences.setState({ reduceMotion: view.still, theme: view.theme });
}

/** Draws what main sends, and tells it how tall that is. */
export function GuidePage({ bridge }: { bridge: GuideBridge }) {
  const [view, setView] = useState<GuideView>();
  const box = useRef<HTMLDivElement>(null);

  useEffect(
    () =>
      bridge.onView((next) => {
        dress(next);
        setView(next);
      }),
    [bridge],
  );

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const tell = () => bridge.height(Math.ceil(element.getBoundingClientRect().height));
    tell();
    // The fonts come later than the words.
    const sizes = new ResizeObserver(tell);
    sizes.observe(element);
    return () => sizes.disconnect();
  }, [bridge, view]);

  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.key === 'Escape') bridge.act('close');
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [bridge]);

  return <div ref={box}>{view && <GuideCard view={view} act={bridge.act} />}</div>;
}
