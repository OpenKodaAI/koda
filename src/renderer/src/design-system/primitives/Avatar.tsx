import { useState, type CSSProperties, type HTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

const sizes = {
  xs: 'size-4 text-[0.5rem]',
  sm: 'size-5 text-[0.5625rem]',
  md: 'size-6 text-2xs',
  lg: 'size-8 text-xs',
  xl: 'size-10 text-sm',
} as const;

export interface AvatarProps extends HTMLAttributes<HTMLSpanElement> {
  /** Full name; initials and the accessible label come from it. */
  name: string;
  src?: string;
  size?: keyof typeof sizes;
  /** Tint the circle with an OKLCH hue instead of neutral grey. */
  hue?: number;
}

/** First letters of the first and last word. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? '';
  const last = words.length > 1 ? (words.at(-1)?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}

/** A person (the user or a teammate) as an initials circle or photo. Agents use `AgentAvatar`. */
export function Avatar({ name, src, size = 'md', hue, className, style, ...props }: AvatarProps) {
  const [failed, setFailed] = useState(false);
  const showImage = src && !failed;

  return (
    <span
      // Nobody has a name while the profile loads, and a picture without one says nothing.
      {...(name.trim()
        ? { role: 'img', 'aria-label': name, title: name }
        : { 'aria-hidden': true })}
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold select-none',
        hue === undefined
          ? 'bg-active text-fg-secondary ring-1 ring-inset ring-line'
          : 'bg-[color-mix(in_srgb,oklch(0.62_0.12_var(--avatar-hue))_22%,var(--avatar-ground,transparent))] text-[oklch(0.8_0.11_var(--avatar-hue))] light:bg-[color-mix(in_srgb,oklch(0.7_0.12_var(--avatar-hue))_20%,var(--avatar-ground,transparent))] light:text-[oklch(0.45_0.13_var(--avatar-hue))]',
        sizes[size],
        className,
      )}
      style={hue === undefined ? style : ({ '--avatar-hue': hue, ...style } as CSSProperties)}
      {...props}
    >
      {showImage ? (
        <img src={src} alt="" className="size-full object-cover" onError={() => setFailed(true)} />
      ) : (
        <span aria-hidden>{initials(name)}</span>
      )}
    </span>
  );
}
