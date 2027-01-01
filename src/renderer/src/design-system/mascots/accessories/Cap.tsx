import { fabricTones, glint, place, headScale, type AccessoryProps } from './materials';

export function Cap(props: AccessoryProps) {
  const { anchors, fabric, id, simple } = props;
  const tone = fabricTones(fabric);
  const g = `${id}-cap`;
  return (
    <g transform={place(50, anchors.head.y, headScale(props), -4)}>
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="0.6" y2="1">
          <stop offset="0" stopColor={tone.light} />
          <stop offset="1" stopColor={tone.dark} />
        </linearGradient>
      </defs>
      {/* Visor, peeking out to the side. */}
      <path d="M2 -1.5C12 -4.5 25 -4 32 0.5C30.5 4 22 5.2 8 3.4Z" fill={tone.dark} />
      <path d="M8 -2C17 -3.6 26 -2.8 31 0.4" stroke={tone.mid} strokeWidth={1} fill="none" />
      <path
        d="M-20 1C-20.5 -12 -11 -19.5 0 -19.5C11 -19.5 20.5 -12 20 1C8 -1.6 -8 -1.6 -20 1Z"
        fill={`url(#${g})`}
      />
      {simple ? null : (
        <>
          <path
            d="M0 -19.3C-3 -12 -3.4 -6 -2.6 -0.8"
            stroke={tone.dark}
            strokeOpacity={0.5}
            strokeWidth={0.8}
            fill="none"
          />
          <path
            d="M-10 -15.5C-12.5 -10 -13 -5 -12.5 -0.2"
            stroke={tone.dark}
            strokeOpacity={0.3}
            strokeWidth={0.7}
            fill="none"
          />
          <path
            d="M-14 -12C-11 -16 -6 -18 -2 -18.4"
            stroke={glint}
            strokeOpacity={0.45}
            strokeWidth={1.4}
            strokeLinecap="round"
            fill="none"
          />
          <path d="M-20 1C-8 -1.6 8 -1.6 20 1" stroke={tone.dark} strokeWidth={1.6} fill="none" />
        </>
      )}
      <ellipse cx={0} cy={-19.4} rx={2.4} ry={1.3} fill={tone.dark} />
    </g>
  );
}
