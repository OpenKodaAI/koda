import { Fragment } from 'react';
import { Tag } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useLabelHue } from '../lib/use-labels';

export interface LabelTagsProps {
  labels: string[];
  /** Show at most this many, then "+N". */
  max?: number;
  size?: 'sm' | 'md';
  className?: string;
}

/** A task's labels as quiet text with the label's colour dot; the rest as "+N". */
export function LabelTags({ labels, max = 3, size = 'sm', className }: LabelTagsProps) {
  const hueOf = useLabelHue();
  if (labels.length === 0) return null;
  const shown = labels.slice(0, max);
  const rest = labels.length - shown.length;
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1', className)}>
      {shown.map((label) => (
        // The space keeps the names apart in the text that screen readers and labels read.
        <Fragment key={label}>
          <Tag size={size} hue={hueOf(label)} className="text-fg-secondary">
            {label}
          </Tag>{' '}
        </Fragment>
      ))}
      {rest > 0 ? (
        <Tag size={size} title={labels.slice(max).join(', ')}>
          +{rest}
        </Tag>
      ) : null}
    </div>
  );
}
