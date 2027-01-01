import { useId } from 'react';
import { cn } from '@/shared/lib/cn';
import type { LogoArt } from './art/parse';
import { isChromatic } from './chromatic';
import type { BrandMark } from './shell-marks';
import { Monogram } from './Monogram';

/** Space around a logo, in its own grid units, so filled marks sit at the optical size of lucide icons. */
const INSET = 2;

function padded(viewBox: string): string {
  const [x, y, w, h] = viewBox.split(/[\s,]+/).map(Number) as [number, number, number, number];
  const pad = (Math.max(w, h) / 24) * INSET;
  return `${x - pad} ${y - pad} ${w + pad * 2} ${h + pad * 2}`;
}

export interface MarkProps {
  mark: BrandMark | undefined;
  /** Name used for the monogram fallback. */
  name: string;
  size: number;
  label: string | undefined;
  color: boolean;
  className?: string;
}

/** Draws a `BrandMark`: packaged logo, lucide concept icon, or monogram. Internal to brands. */
export function Mark({ mark, name, size, label, color, className }: MarkProps) {
  const uid = useId().replace(/[^\w-]/g, '');
  const a11y = {
    role: label ? 'img' : undefined,
    'aria-label': label,
    'aria-hidden': label ? undefined : true,
    focusable: 'false' as const,
  };

  if (!mark) return <Monogram text={name} size={size} label={label} className={className} />;

  if (mark.kind === 'interface') {
    const { Icon } = mark;
    return <Icon size={size} strokeWidth={1.75} className={cn('shrink-0', className)} {...a11y} />;
  }

  const art: LogoArt = (color && mark.color) || mark.mono;
  // Multicolour artwork carries its own fills; unfilled shapes keep SVG's default (black).
  const fill =
    color && mark.color ? undefined : color && isChromatic(mark.hex) ? mark.hex : 'currentColor';
  // Ids in packaged artwork (gradients, clips, masks) are fixed; make them unique per instance.
  const body = art.body.replace(/(\bid="|url\(#|href="#)/g, `$1k${uid}-`);

  return (
    <svg
      viewBox={padded(art.viewBox)}
      width={size}
      height={size}
      fill={fill}
      fillRule={art.fillRule}
      className={cn('shrink-0', className)}
      {...a11y}
      dangerouslySetInnerHTML={{ __html: body }}
    />
  );
}
