import { HardDrive } from 'lucide-react';
import type { GitProvider } from '@/domain';
import { brandLabel } from './labels';
import { Mark } from './Mark';
import { gitMarks } from './shell-marks';

export interface GitProviderMarkProps {
  provider: GitProvider;
  size?: number;
  /** Accessible name; decorative when omitted. */
  label?: string;
  className?: string;
}

/** Logo of a profile's service; a neutral drive for local-only profiles. */
export function GitProviderMark({ provider, size = 14, label, className }: GitProviderMarkProps) {
  if (provider !== 'local') {
    return (
      <Mark
        mark={gitMarks[provider]}
        name={brandLabel(provider)}
        size={size}
        label={label}
        color
        className={className}
      />
    );
  }
  return label ? (
    <HardDrive role="img" aria-label={label} strokeWidth={1.75} size={size} className={className} />
  ) : (
    <HardDrive aria-hidden strokeWidth={1.75} size={size} className={className} />
  );
}
