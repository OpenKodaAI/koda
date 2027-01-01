import { fabricTones, glint, place, type AccessoryProps } from './materials';

const WING =
  'M-1.5 -1.6C-6 -5.8 -11 -6.6 -12.2 -4.8C-13.4 -2.4 -13.4 2.4 -12.2 4.8C-11 6.6 -6 5.8 -1.5 1.6Z';

export function BowTie({ anchors, fabric, id, simple }: AccessoryProps) {
  const tone = fabricTones(fabric);
  const g = `${id}-bow`;
  return (
    <g transform={place(50, anchors.neck.y - 2, 1.35)}>
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={tone.light} />
          <stop offset="1" stopColor={tone.dark} />
        </linearGradient>
      </defs>
      <path d={WING} fill={`url(#${g})`} />
      <path d={WING} fill={`url(#${g})`} transform="scale(-1 1)" />
      {simple ? null : (
        <path
          d="M-4 -1.6C-6.6 -2.4 -8.6 -2.6 -10.4 -2M-4 1.6C-6.6 2.4 -8.6 2.6 -10.4 2M4 -1.6C6.6 -2.4 8.6 -2.6 10.4 -2M4 1.6C6.6 2.4 8.6 2.6 10.4 2"
          stroke={tone.dark}
          strokeOpacity={0.6}
          strokeWidth={0.7}
          fill="none"
          strokeLinecap="round"
        />
      )}
      <rect x={-2.8} y={-3.2} width={5.6} height={6.4} rx={1.8} fill={tone.mid} />
      {simple ? null : (
        <rect x={-1.8} y={-2.4} width={1.6} height={2.4} rx={0.8} fill={glint} opacity={0.35} />
      )}
    </g>
  );
}
