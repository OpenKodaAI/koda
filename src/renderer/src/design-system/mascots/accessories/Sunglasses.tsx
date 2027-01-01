import { glint, ink, inkLight, faceScale, type AccessoryProps } from './materials';

export function Sunglasses({ anchors, boost, id, simple }: AccessoryProps) {
  const { y, gap } = anchors.eyes;
  const g = `${id}-shades`;
  const w = 21;
  const h = 17;
  const lx = 50 - gap / 2 - 0.6;
  const rx = 50 + gap / 2 + 0.6;
  const lens = (cx: number) =>
    `M${cx - w / 2} ${y - h / 2 + 1}Q${cx - w / 2} ${y - h / 2} ${cx - w / 2 + 2} ${y - h / 2}L${cx + w / 2 - 2} ${y - h / 2}Q${cx + w / 2} ${y - h / 2} ${cx + w / 2} ${y - h / 2 + 2}Q${cx + w / 2 - 1} ${y + h / 2} ${cx} ${y + h / 2}Q${cx - w / 2 + 0.6} ${y + h / 2} ${cx - w / 2} ${y - h / 2 + 1}Z`;
  return (
    <g transform={faceScale(boost, y)}>
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="0.3" y2="1">
          <stop offset="0" stopColor={inkLight} />
          <stop offset="1" stopColor={ink} />
        </linearGradient>
      </defs>
      <path
        d={`M${lx - w / 2} ${y - 4}L${anchors.sides.left + 1.5} ${y - 5}M${rx + w / 2} ${y - 4}L${anchors.sides.right - 1.5} ${y - 5}`}
        stroke={ink}
        strokeWidth={1.4}
        strokeLinecap="round"
      />
      {[lx, rx].map((cx) => (
        <g key={cx}>
          <path d={lens(cx)} fill={`url(#${g})`} opacity={0.9} />
          <path d={lens(cx)} fill="none" stroke={ink} strokeWidth={1.3} />
          {simple ? null : (
            <path
              d={`M${cx - 4.6} ${y + 2.6}L${cx + 1.4} ${y - 4.4}M${cx - 1.4} ${y + 3.6}L${cx + 3.6} ${y - 2.2}`}
              stroke={glint}
              strokeOpacity={0.38}
              strokeWidth={1.1}
              strokeLinecap="round"
            />
          )}
        </g>
      ))}
      <path
        d={`M${lx + w / 2} ${y - 3.4}Q50 ${y - 5.6} ${rx - w / 2} ${y - 3.4}`}
        stroke={ink}
        strokeWidth={1.8}
        fill="none"
      />
    </g>
  );
}
