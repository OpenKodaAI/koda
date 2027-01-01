import type { HTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';
import { platform as currentPlatform, type Platform } from '@/shared/lib/platform';

const macKeys: Record<string, string> = {
  mod: '⌘',
  cmd: '⌘',
  ctrl: '⌃',
  shift: '⇧',
  alt: '⌥',
  option: '⌥',
  enter: '↵',
  return: '↵',
  esc: 'esc',
  escape: 'esc',
  backspace: '⌫',
  delete: '⌦',
  tab: '⇥',
  space: 'Space',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
};

const otherKeys: Record<string, string> = {
  mod: 'Ctrl',
  cmd: 'Ctrl',
  ctrl: 'Ctrl',
  shift: 'Shift',
  alt: 'Alt',
  option: 'Alt',
  enter: '↵',
  return: '↵',
  esc: 'Esc',
  escape: 'Esc',
  backspace: 'Backspace',
  delete: 'Del',
  tab: 'Tab',
  space: 'Space',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
};

/** Maps key names (`mod`, `shift`, `alt`, `enter`, `esc`, letters…) to their platform labels. */
export function formatKeys(keys: string[], platform: Platform = currentPlatform): string[] {
  const table = platform === 'mac' ? macKeys : otherKeys;
  return keys.map(
    (key) => table[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key),
  );
}

export interface KbdProps extends HTMLAttributes<HTMLElement> {
  /** Key names, e.g. `['mod', 'K']`. */
  keys: string[];
  /** Drop the keycap chrome — for use inside buttons and menu rows. */
  bare?: boolean;
  /** Override the detected platform (tests, previews). */
  platform?: Platform;
}

/** Keyboard shortcut hint. `mod` renders ⌘ on macOS and Ctrl elsewhere. */
export function Kbd({ keys, bare, platform = currentPlatform, className, ...props }: KbdProps) {
  const labels = formatKeys(keys, platform);
  return (
    <kbd
      className={cn(
        // No keys on glass.
        'touch:hidden',
        'inline-flex shrink-0 items-center font-sans text-xs whitespace-nowrap text-fg-muted tabular',
        bare ? (platform === 'mac' ? 'gap-px' : 'gap-1') : 'gap-0.75 text-2xs',
        className,
      )}
      {...props}
    >
      {labels.map((label, index) => (
        <span
          key={index}
          className={
            bare
              ? undefined
              : 'flex h-5 min-w-5 items-center justify-center rounded-sm bg-control px-1'
          }
        >
          {label}
        </span>
      ))}
    </kbd>
  );
}
