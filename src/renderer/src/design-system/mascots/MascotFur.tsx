import type { MascotShape } from '@/domain';
import type { MascotPalette } from './color';
import { furGeometry, shapeGeometry } from './geometry';
import { hashSeed } from './seed';

export interface MascotFurProps {
  shape: MascotShape;
  seed: string;
  palette: MascotPalette;
  /** Unique id prefix for gradients and filters. */
  id: string;
  /** Small sizes: a smooth body with the same lighting, no strands. */
  smooth: boolean;
  /** Medium sizes and up: adds a fine fur grain on top of the strands. */
  grain: boolean;
  /** Large sizes: twice the strands, finer, so they read as fur instead of hatching. */
  dense: boolean;
}

/**
 * The plush body: a dark back fringe for depth, a lit body, a soft front fringe, combed strands
 * in shadow and highlight, and ambient occlusion at the bottom.
 */
export function MascotFur({ shape, seed, palette, id, smooth, grain, dense }: MascotFurProps) {
  const { body } = shapeGeometry(shape);
  const lit = `${id}-lit`;
  const occlusion = `${id}-occ`;
  const shine = `${id}-shine`;
  const shadow = `${id}-shadow`;
  const noise = `${id}-noise`;

  const defs = (
    <defs>
      <radialGradient id={lit} gradientUnits="userSpaceOnUse" cx={40} cy={34} r={66}>
        <stop offset="0" stopColor={palette.light} />
        <stop offset="0.42" stopColor={palette.base} />
        <stop offset="1" stopColor={palette.dark} />
      </radialGradient>
      <linearGradient id={occlusion} gradientUnits="userSpaceOnUse" x1={0} y1={44} x2={0} y2={92}>
        <stop offset="0" stopColor={palette.deep} stopOpacity="0" />
        <stop offset="1" stopColor={palette.deep} stopOpacity="0.55" />
      </linearGradient>
      {smooth ? null : (
        <>
          <radialGradient id={shine} gradientUnits="userSpaceOnUse" cx={38} cy={30} r={58}>
            <stop offset="0" stopColor={palette.sheen} stopOpacity="0.62" />
            <stop offset="0.55" stopColor={palette.sheen} stopOpacity="0.2" />
            <stop offset="1" stopColor={palette.sheen} stopOpacity="0.03" />
          </radialGradient>
          <linearGradient id={shadow} gradientUnits="userSpaceOnUse" x1={0} y1={20} x2={0} y2={92}>
            <stop offset="0" stopColor={palette.deep} stopOpacity="0.16" />
            <stop offset="1" stopColor={palette.deep} stopOpacity="0.55" />
          </linearGradient>
        </>
      )}
      {grain ? (
        <filter id={noise} x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.95 0.32"
            numOctaves={2}
            seed={hashSeed(seed) % 1000}
            result="n"
          />
          <feColorMatrix
            in="n"
            type="matrix"
            values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 -2.4 1.25"
            result="speck"
          />
          <feComposite in="speck" in2="SourceGraphic" operator="in" />
        </filter>
      ) : null}
    </defs>
  );

  if (smooth) {
    return (
      <g className="km-fur">
        {defs}
        <path d={body} fill={`url(#${lit})`} />
        <path d={body} fill={`url(#${occlusion})`} />
        <path d={body} fill="none" stroke={palette.deep} strokeOpacity={0.35} strokeWidth={1.4} />
      </g>
    );
  }

  const fur = furGeometry(shape, seed, dense);
  return (
    <g className="km-fur">
      {defs}
      <path d={fur.back} fill={palette.deep} />
      <path d={body} fill={`url(#${lit})`} />
      <g className="km-fringe">
        <path d={fur.front} fill={`url(#${lit})`} />
      </g>
      <path
        d={fur.dark}
        fill="none"
        stroke={`url(#${shadow})`}
        strokeWidth={dense ? 0.42 : 0.55}
        strokeLinecap="round"
      />
      <path
        d={fur.light}
        fill="none"
        stroke={`url(#${shine})`}
        strokeWidth={dense ? 0.34 : 0.42}
        strokeLinecap="round"
      />
      <path d={body} fill={`url(#${occlusion})`} />
      {grain ? <path d={body} fill="black" filter={`url(#${noise})`} opacity={0.2} /> : null}
    </g>
  );
}
