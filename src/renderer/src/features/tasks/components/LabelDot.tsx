import { hueColor } from './StateGlyph';
import { useLabelHue } from '../lib/use-labels';

export interface LabelDotProps {
  label: string;
}

/** The coloured dot a label uses everywhere: the catalogue's colour for that label. */
export function LabelDot({ label }: LabelDotProps) {
  const hue = useLabelHue()(label);
  return (
    <span
      aria-hidden
      className="size-2 shrink-0 rounded-full"
      style={{ background: hueColor(hue) }}
    />
  );
}
