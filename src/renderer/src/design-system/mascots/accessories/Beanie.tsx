import { fabricTones, glint, place, headScale, type AccessoryProps } from './materials';

export function Beanie(props: AccessoryProps) {
  const { anchors, fabric, id, simple } = props;
  const tone = fabricTones(fabric);
  const g = `${id}-beanie`;
  const ribs = Array.from({ length: 11 }, (_, i) => -18 + i * 3.6);
  return (
    <g transform={place(50, anchors.head.y + 4, headScale(props))}>
      <defs>
        <radialGradient id={g} cx="0.35" cy="0.2" r="0.9">
          <stop offset="0" stopColor={tone.light} />
          <stop offset="1" stopColor={tone.dark} />
        </radialGradient>
      </defs>
      <path d="M-19 -2C-19 -16 -10 -23.5 0 -23.5C10 -23.5 19 -16 19 -2Z" fill={`url(#${g})`} />
      {simple
        ? null
        : [-12, -6, 0, 6, 12].map((x) => (
            <path
              key={x}
              d={`M${x * 0.5} -22.6Q${x * 0.95} -12 ${x} -3`}
              stroke={tone.dark}
              strokeOpacity={0.35}
              strokeWidth={0.7}
              fill="none"
            />
          ))}
      <rect x={-21} y={-6} width={42} height={8.5} rx={4} fill={tone.mid} />
      {simple
        ? null
        : ribs.map((x) => (
            <line
              key={x}
              x1={x}
              y1={-4.6}
              x2={x}
              y2={1.2}
              stroke={tone.dark}
              strokeOpacity={0.45}
              strokeWidth={1.1}
              strokeLinecap="round"
            />
          ))}
      <rect x={-21} y={-6} width={42} height={2.6} rx={1.3} fill={tone.light} opacity={0.35} />
      <circle cx={0} cy={-25} r={5.4} fill={tone.light} />
      {simple ? null : (
        <>
          <circle cx={0.8} cy={-24} r={5} fill={tone.mid} opacity={0.55} />
          <circle cx={-1.6} cy={-26.8} r={2} fill={glint} opacity={0.35} />
        </>
      )}
    </g>
  );
}
