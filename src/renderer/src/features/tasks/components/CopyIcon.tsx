import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { IconButton, Tooltip } from '@/design-system/primitives';

export interface CopyIconProps {
  label: string;
  onCopy: () => void;
}

/** Small copy button that shows a check for a moment after copying. */
export function CopyIcon({ label, onCopy }: CopyIconProps) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const id = window.setTimeout(() => setDone(false), 1400);
    return () => window.clearTimeout(id);
  }, [done]);
  return (
    <Tooltip content={label}>
      <IconButton
        label={label}
        size="xs"
        onClick={() => {
          onCopy();
          setDone(true);
        }}
      >
        {done ? <Check strokeWidth={2} className="text-success" /> : <Copy strokeWidth={1.75} />}
      </IconButton>
    </Tooltip>
  );
}
