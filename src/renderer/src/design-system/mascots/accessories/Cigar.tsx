import { glint, gold, goldLight, leaf, leafDark, place, type AccessoryProps } from './materials';

export function Cigar({ anchors, boost, simple }: AccessoryProps) {
  const y = anchors.eyes.y + (anchors.mouth.y - anchors.eyes.y + 0.5) * boost;
  return (
    <g transform={place(57, y, Math.min(1.6, 1.2 * boost), 14)}>
      <rect x={0} y={-2.1} width={21} height={4.2} rx={2.1} fill={leaf} />
      <rect x={0} y={0.4} width={21} height={1.7} rx={0.85} fill={leafDark} opacity={0.6} />
      <rect x={3} y={-2.1} width={3.2} height={4.2} fill={gold} />
      <rect x={3} y={-2.1} width={3.2} height={1.2} fill={goldLight} opacity={0.7} />
      <rect x={19.4} y={-2.1} width={2.6} height={4.2} rx={1.2} fill="oklch(0.78 0.01 80)" />
      <circle className="km-ember" cx={22} cy={0} r={1.5} fill="oklch(0.72 0.19 40)" />
      {simple ? null : (
        <path
          className="km-smoke"
          d="M23 -2.6C21 -6 25.4 -7.6 23.6 -11C22.4 -13.4 24.6 -15 24 -17"
          fill="none"
          stroke={glint}
          strokeOpacity={0.5}
          strokeWidth={1}
          strokeLinecap="round"
        />
      )}
    </g>
  );
}
