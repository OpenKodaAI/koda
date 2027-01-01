import {
  fabricTones,
  glint,
  ink,
  inkLight,
  place,
  headScale,
  type AccessoryProps,
} from './materials';

export function TopHat(props: AccessoryProps) {
  const { anchors, fabric, id, simple } = props;
  const tone = fabricTones(fabric);
  const g = `${id}-tophat`;
  return (
    <g transform={place(50, anchors.head.y, headScale(props) * 0.92, 3)}>
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={inkLight} />
          <stop offset="0.35" stopColor={ink} />
          <stop offset="1" stopColor="oklch(0.16 0.01 265)" />
        </linearGradient>
      </defs>
      <ellipse cx={0} cy={0} rx={25} ry={4.6} fill={ink} />
      <path
        d="M-14 -0.5L-15.2 -27C-15.2 -29.5 15.2 -29.5 15.2 -27L14 -0.5C14 1.6 -14 1.6 -14 -0.5Z"
        fill={`url(#${g})`}
      />
      <path d="M-14.3 -7.5L14.3 -7.5L14 -1C14 0.8 -14 0.8 -14 -1Z" fill={tone.mid} />
      <path d="M-14.3 -7.5L14.3 -7.5" stroke={tone.light} strokeWidth={0.8} />
      <ellipse cx={0} cy={-27.6} rx={15.2} ry={2.4} fill={inkLight} />
      {simple ? null : (
        <>
          <path
            d="M-10.5 -24L-10 -10"
            stroke={glint}
            strokeOpacity={0.25}
            strokeWidth={1.6}
            strokeLinecap="round"
          />
          <path d="M-23 -0.6C-14 3 14 3 23 -0.6" stroke={inkLight} strokeWidth={0.8} fill="none" />
        </>
      )}
    </g>
  );
}
