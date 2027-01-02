import { SquareTerminal } from 'lucide-react';
import { ProviderIcon } from '@/design-system/brands';
import { agentCli, isAgentCli } from '@/services';
import type { Installation } from './installations';

/** Whose program it is. An ACP agent is the person's own command, so it gets a terminal. */
export function RuntimeMark({ kind }: { kind: Installation['kind'] }) {
  const brand = isAgentCli(kind) ? agentCli(kind).brand : undefined;
  return (
    <span aria-hidden className="flex size-5 shrink-0 items-center justify-center text-fg">
      {brand ? (
        <ProviderIcon brand={brand} size={20} label={null} color />
      ) : (
        <SquareTerminal strokeWidth={1.75} className="size-5 text-fg-muted" />
      )}
    </span>
  );
}
