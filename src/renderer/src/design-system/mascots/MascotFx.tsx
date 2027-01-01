import type { MascotPalette } from './color';
import type { MascotAnchors } from './geometry';
import type { MascotMood } from './performances';

export interface MascotFxProps {
  mood: MascotMood;
  anchors: MascotAnchors;
  palette: MascotPalette;
}

/**
 * One pop, in its own unit space: a ring opening up with a confetti dot and a tilted confetti
 * dash beside it. Laid out around the centre so it scales from its middle (`fill-box`).
 */
function Pop({ ring, flip }: { ring: string; flip: boolean }) {
  return (
    <g transform={flip ? 'scale(-1 1)' : undefined}>
      <circle r={0.5} fill="none" stroke={ring} strokeWidth={0.24} />
      <circle cx={0.92} cy={-0.62} r={0.17} fill={ring} />
      <rect
        x={-1.1}
        y={0.62}
        width={0.42}
        height={0.18}
        rx={0.09}
        fill={ring}
        transform="rotate(-28 -0.89 0.71)"
      />
    </g>
  );
}

/** Quiet ornaments around large mascots. The eyes carry the mood; these only underline it. */
export function MascotFx({ mood, anchors, palette }: MascotFxProps) {
  switch (mood) {
    case 'success':
      return (
        <g>
          {[
            { x: 14, y: anchors.top + 4, s: 4.2, d: 0 },
            { x: 86, y: anchors.top - 1, s: 3.4, d: 0.6 },
            { x: 90, y: anchors.top + 20, s: 2.6, d: 1.2 },
          ].map(({ x, y, s, d }, i) => (
            <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
              <g className="km-pop" style={{ animationDelay: `${d}s` }}>
                <Pop ring={palette.ring} flip={i % 2 === 1} />
              </g>
            </g>
          ))}
        </g>
      );
    case 'waiting':
      return (
        <g transform={`translate(84 ${anchors.top + 4})`}>
          <g className="km-badge">
            <circle r={7.5} fill="var(--warning-mark)" />
            <rect x={-1.2} y={-4.6} width={2.4} height={5.6} rx={1.2} fill="var(--bg-canvas)" />
            <circle cy={3.4} r={1.35} fill="var(--bg-canvas)" />
          </g>
        </g>
      );
    case 'sleeping':
      return (
        <g
          fill="var(--fg-muted)"
          fontFamily="var(--font-sans)"
          fontWeight={700}
          transform={`translate(76 ${anchors.top + 2})`}
        >
          <text className="km-z" fontSize={12}>
            z
          </text>
          <text className="km-z" fontSize={9} x={7} y={-8} style={{ animationDelay: '-1.6s' }}>
            z
          </text>
        </g>
      );
    default:
      return null;
  }
}
