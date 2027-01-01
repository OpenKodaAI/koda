import { useEffect } from 'react';

/** Less than this is a bar of the browser that comes and goes, and no keyboard. */
const KEYBOARD_FROM = 120;

/**
 * Safari draws the keyboard over the page and moves the whole page up, so the bar on top goes out of
 * sight. This gives the height of the keyboard to the styles: the app then ends above it and stays
 * where it is. Chrome makes the window smaller by itself (`interactive-widget` in the page of the
 * phone), and then there is nothing left to take away.
 */
export function useKeyboardHeight(): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const { style } = document.documentElement;
    const measure = () => {
      // Two fingers make the view smaller too. That is no keyboard.
      const covered = view.scale > 1.01 ? 0 : window.innerHeight - view.height;
      if (covered < KEYBOARD_FROM) {
        style.removeProperty('--keyboard-height');
        return;
      }
      style.setProperty('--keyboard-height', `${Math.round(covered)}px`);
      window.scrollTo(0, 0);
    };
    measure();
    view.addEventListener('resize', measure);
    return () => {
      view.removeEventListener('resize', measure);
      style.removeProperty('--keyboard-height');
    };
  }, []);
}
