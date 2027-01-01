import { place, type AccessoryProps } from './materials';

const ROOTS = [-6, -4, -2, 0, 2, 4, 6];

const strand = (x: number) => {
  const lift = 12 - Math.abs(x) * 0.9;
  return `M${x} 3C${x - 1.5} ${-lift * 0.6} ${x * 0.3 + 1} ${-lift - 3} ${x * 0.35 + 6} ${-lift - 2.5}`;
};

export function Tuft({ anchors, palette, simple }: AccessoryProps) {
  return (
    <g transform={place(50, anchors.top + 4.5, 1.15)} fill="none" strokeLinecap="round">
      {ROOTS.map((x) => (
        <path key={`d${x}`} d={strand(x)} stroke={palette.dark} strokeWidth={2.6} />
      ))}
      {ROOTS.map((x) => (
        <path key={`b${x}`} d={strand(x)} stroke={palette.base} strokeWidth={1.4} />
      ))}
      {simple ? null : (
        <path d={strand(-2)} stroke={palette.sheen} strokeOpacity={0.55} strokeWidth={0.5} />
      )}
    </g>
  );
}
