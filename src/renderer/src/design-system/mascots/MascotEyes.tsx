import type { Ref } from 'react';
import { eyeAttrs } from './eye-driver';
import type { EyePair } from './expressions';

export interface MascotEyesProps {
  eyes: EyePair;
  /** Face centre in the viewBox. */
  cx: number;
  cy: number;
  /** Scale around the face centre, so small mascots keep a legible face. */
  boost: number;
  /** Small sizes drop the felt shadow and shading. */
  flat: boolean;
  id: string;
  leftRef: Ref<SVGGElement>;
  rightRef: Ref<SVGGElement>;
}

const CREAM_TOP = 'oklch(0.97 0.018 88)';
const CREAM_BOTTOM = 'oklch(0.87 0.03 78)';
const CREAM_FLAT = 'oklch(0.94 0.024 85)';
const SHADOW = 'oklch(0.18 0.02 60)';

/** Two felt pills, the whole face. Their geometry is animated by the eye driver. */
export function MascotEyes({ eyes, cx, cy, boost, flat, id, leftRef, rightRef }: MascotEyesProps) {
  const felt = `${id}-felt`;
  const transform =
    boost === 1 ? undefined : `translate(${cx} ${cy}) scale(${boost}) translate(${-cx} ${-cy})`;

  const eye = (index: 0 | 1) => {
    const attrs = eyeAttrs(eyes[index], cx, cy);
    const { transform: place, ...box } = attrs;
    return (
      <g ref={index === 0 ? leftRef : rightRef} transform={place}>
        {flat ? null : (
          <g transform="translate(0.35 0.9)">
            <rect {...box} fill={SHADOW} opacity={0.38} />
          </g>
        )}
        <rect {...box} fill={flat ? CREAM_FLAT : `url(#${felt})`} />
      </g>
    );
  };

  return (
    <g className="km-eyes" transform={transform}>
      {flat ? null : (
        <defs>
          <linearGradient id={felt} x1="0" y1="0" x2="0.25" y2="1">
            <stop offset="0" stopColor={CREAM_TOP} />
            <stop offset="1" stopColor={CREAM_BOTTOM} />
          </linearGradient>
        </defs>
      )}
      {eye(0)}
      {eye(1)}
    </g>
  );
}
