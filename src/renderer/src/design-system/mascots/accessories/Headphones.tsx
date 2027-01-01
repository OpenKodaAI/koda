import { fabricTones, glint, ink, inkLight, type AccessoryProps } from './materials';

export function Headphones({ anchors, fabric, id, simple }: AccessoryProps) {
  const tone = fabricTones(fabric);
  const g = `${id}-cups`;
  const { left, right, y } = anchors.sides;
  const top = anchors.top - 3.5;
  const cup = (x: number, side: -1 | 1) => (
    <g key={side}>
      <rect x={x - 5.5} y={y - 10} width={11} height={20} rx={5.5} fill={`url(#${g})`} />
      <rect
        x={x - 5.5 + (side < 0 ? 7.2 : 0)}
        y={y - 8}
        width={3.8}
        height={16}
        rx={1.7}
        fill={tone.mid}
      />
      {simple ? null : (
        <rect x={x - 2.6} y={y - 6.6} width={1.3} height={6} rx={0.65} fill={glint} opacity={0.3} />
      )}
    </g>
  );
  return (
    <g>
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={inkLight} />
          <stop offset="1" stopColor={ink} />
        </linearGradient>
      </defs>
      <path
        d={`M${left + 1} ${y - 6}C${left - 2} ${top + 8} ${36} ${top} 50 ${top}C${64} ${top} ${right + 2} ${top + 8} ${right - 1} ${y - 6}`}
        fill="none"
        stroke={ink}
        strokeWidth={4.2}
        strokeLinecap="round"
      />
      {simple ? null : (
        <path
          d={`M${left + 4} ${top + 12}C${40} ${top + 1.2} ${60} ${top + 1.2} ${right - 4} ${top + 12}`}
          fill="none"
          stroke={tone.light}
          strokeOpacity={0.55}
          strokeWidth={1}
          strokeLinecap="round"
        />
      )}
      {cup(left - 1, -1)}
      {cup(right + 1, 1)}
    </g>
  );
}
