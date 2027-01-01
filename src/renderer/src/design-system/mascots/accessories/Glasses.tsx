import { glint, ink, faceScale, type AccessoryProps } from './materials';

const LENS_R = 11;

export function Glasses({ anchors, boost, simple }: AccessoryProps) {
  const { y, gap } = anchors.eyes;
  const lx = 50 - gap / 2;
  const rx = 50 + gap / 2;
  const temple = (side: -1 | 1) => {
    const edge = side < 0 ? anchors.sides.left + 1.5 : anchors.sides.right - 1.5;
    const start = side < 0 ? lx - LENS_R : rx + LENS_R;
    return `M${start} ${y - 1.5}L${edge} ${y - 3}`;
  };
  return (
    <g transform={faceScale(boost, y)} fill="none">
      <path d={temple(-1)} stroke={ink} strokeWidth={1.2} strokeLinecap="round" />
      <path d={temple(1)} stroke={ink} strokeWidth={1.2} strokeLinecap="round" />
      {[lx, rx].map((x) => (
        <g key={x}>
          <circle cx={x} cy={y} r={LENS_R} fill={glint} fillOpacity={0.1} />
          <circle cx={x} cy={y} r={LENS_R} stroke={ink} strokeWidth={simple ? 2 : 1.5} />
          {simple ? null : (
            <path
              d={`M${x - 6.4} ${y - 4.6}A7.6 7.6 0 0 1 ${x - 1.6} ${y - 7.6}`}
              stroke={glint}
              strokeOpacity={0.75}
              strokeWidth={1}
              strokeLinecap="round"
            />
          )}
        </g>
      ))}
      <path
        d={`M${lx + LENS_R - 0.4} ${y - 1.4}Q50 ${y - 4.4} ${rx - LENS_R + 0.4} ${y - 1.4}`}
        stroke={ink}
        strokeWidth={1.4}
      />
    </g>
  );
}
