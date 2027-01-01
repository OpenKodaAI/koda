import { Tag } from '@/design-system/primitives';
import { labelHue } from '../lib/labels';

export interface LabelTagProps {
  name: string;
  hue?: number;
}

/** A repository label with its hue dot. */
export function LabelTag({ name, hue }: LabelTagProps) {
  return (
    <Tag size="sm" hue={hue ?? labelHue(name)}>
      {name}
    </Tag>
  );
}
