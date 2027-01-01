import {
  fabricTones,
  glint,
  gold,
  goldDark,
  goldLight,
  place,
  headScale,
  type AccessoryProps,
} from './materials';

export function Crown(props: AccessoryProps) {
  const { anchors, fabric, id, simple } = props;
  const tone = fabricTones(fabric);
  const g = `${id}-crown`;
  return (
    <g transform={place(50, anchors.head.y + 2.5, headScale(props) * 0.72, -6)}>
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="0.3" y2="1">
          <stop offset="0" stopColor={goldLight} />
          <stop offset="0.45" stopColor={gold} />
          <stop offset="1" stopColor={goldDark} />
        </linearGradient>
      </defs>
      <path
        d="M-17 0L-18.5 -17L-9 -9L0 -21L9 -9L18.5 -17L17 0C10 1.6 -10 1.6 -17 0Z"
        fill={`url(#${g})`}
        stroke={goldDark}
        strokeWidth={0.8}
        strokeLinejoin="round"
      />
      <path
        d="M-17 -4.6C-10 -3.2 10 -3.2 17 -4.6"
        stroke={goldDark}
        strokeWidth={0.9}
        fill="none"
      />
      {[-18.5, 0, 18.5].map((x) => (
        <circle
          key={x}
          cx={x}
          cy={x === 0 ? -21.6 : -17.6}
          r={2}
          fill={goldLight}
          stroke={goldDark}
          strokeWidth={0.6}
        />
      ))}
      <circle cx={0} cy={-1.8} r={2.2} fill={tone.mid} />
      {simple ? null : (
        <>
          <circle cx={-9} cy={-1.9} r={1.4} fill={tone.light} />
          <circle cx={9} cy={-1.9} r={1.4} fill={tone.light} />
          <circle cx={-0.6} cy={-2.5} r={0.7} fill={glint} />
        </>
      )}
    </g>
  );
}
