import { Hash } from 'lucide-react';
import { ProviderIcon } from '@/design-system/brands';
import { AgentAvatar } from '@/design-system/mascots';
import { StatusGlyph } from '@/design-system/primitives';
import type { Leading } from '../lib/results';

export interface ResultLeadingProps {
  leading: Leading;
}

/** The 24px visual at the start of a result row. */
export function ResultLeading({ leading }: ResultLeadingProps) {
  return (
    <span className="flex size-6 shrink-0 items-center justify-center text-fg-muted">
      {leading.kind === 'agent' ? (
        <AgentAvatar
          agent={leading.agent}
          size="sm"
          showStatus={false}
          animated={false}
          label={null}
        />
      ) : leading.kind === 'channel' ? (
        <Hash strokeWidth={1.75} className="size-4" />
      ) : leading.kind === 'status' ? (
        <StatusGlyph status={leading.status} size={14} />
      ) : leading.kind === 'provider' ? (
        <ProviderIcon brand={leading.brand} size={16} label={null} color />
      ) : (
        <leading.icon strokeWidth={1.75} className="size-4" />
      )}
    </span>
  );
}
