import { glint, gold, goldDark, goldLight, faceScale, type AccessoryProps } from './materials';

export function Monocle({ anchors, boost, simple }: AccessoryProps) {
  const { y, gap } = anchors.eyes;
  const x = 50 + gap / 2;
  const r = 11.2;
  return (
    <g transform={faceScale(boost, y)} fill="none">
      <path
        d={`M${x + r * 0.6} ${y + r * 0.8}C${x + 6} ${y + 14} ${x + 2} ${y + 18} ${x + 10} ${y + 24}`}
        stroke={goldDark}
        strokeWidth={0.9}
        strokeDasharray={simple ? undefined : '1.2 0.9'}
        strokeLinecap="round"
      />
      <circle cx={x} cy={y} r={r} fill={glint} fillOpacity={0.12} />
      <circle cx={x} cy={y} r={r} stroke={goldDark} strokeWidth={2.4} />
      <circle cx={x} cy={y} r={r} stroke={gold} strokeWidth={1.4} />
      {simple ? null : (
        <path
          d={`M${x - 5.6} ${y - 3}A6.4 6.4 0 0 1 ${x - 2} ${y - 6.4}`}
          stroke={goldLight}
          strokeWidth={0.9}
          strokeLinecap="round"
        />
      )}
    </g>
  );
}
