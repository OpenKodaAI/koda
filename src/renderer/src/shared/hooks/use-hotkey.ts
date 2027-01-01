import { useEffect } from 'react';
import { platform } from '@/shared/lib/platform';

/**
 * Binds a global keyboard shortcut. `combo` uses "mod" for ⌘ on macOS and Ctrl elsewhere:
 *
 *   useHotkey('mod+k', openSearch);
 *   useHotkey('mod+shift+p', openPalette);
 */
export function useHotkey(combo: string, handler: (event: KeyboardEvent) => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const parts = combo.toLowerCase().split('+');
    const key = parts.at(-1);
    const wantsMod = parts.includes('mod');
    const wantsShift = parts.includes('shift');
    const wantsAlt = parts.includes('alt');

    const onKeyDown = (event: KeyboardEvent) => {
      const mod = platform === 'mac' ? event.metaKey : event.ctrlKey;
      if (event.key.toLowerCase() !== key) return;
      if (mod !== wantsMod || event.shiftKey !== wantsShift || event.altKey !== wantsAlt) return;
      event.preventDefault();
      handler(event);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [combo, handler, enabled]);
}
