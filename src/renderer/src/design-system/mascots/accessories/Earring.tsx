import {
  fabricTones,
  glint,
  gold,
  goldDark,
  goldLight,
  place,
  type AccessoryProps,
} from './materials';

export function Earring({ anchors, fabric, simple }: AccessoryProps) {
  const tone = fabricTones(fabric);
  const { x, y } = anchors.ear;
  return (
    <g transform={place(x, y, 1.3)}>
      <g className="km-earring">
        <circle cx={0} cy={0} r={1.4} fill={goldDark} />
        <circle cx={0} cy={4.6} r={4} fill="none" stroke={goldDark} strokeWidth={1.8} />
        <circle cx={0} cy={4.6} r={4} fill="none" stroke={gold} strokeWidth={1.1} />
        <circle cx={0} cy={8.8} r={1.9} fill={tone.mid} />
        {simple ? null : (
          <>
            <path
              d="M-3 2.4A3.6 3.6 0 0 1 -0.6 0.8"
              stroke={goldLight}
              strokeWidth={0.6}
              fill="none"
            />
            <circle cx={-0.6} cy={8.2} r={0.6} fill={glint} opacity={0.8} />
          </>
        )}
      </g>
    </g>
  );
}
