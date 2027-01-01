import { SquareTerminal } from 'lucide-react';
import type { ProviderBrand } from '@/domain';
import { ProviderIcon } from '@/design-system/brands';
import { family, type Installation } from './installations';

/** Whose program it is. An ACP agent is the person's own command, so it gets a terminal. */
const BRANDS: Partial<Record<string, ProviderBrand>> = {
  'claude-cli': 'anthropic',
  codex: 'openai',
  copilot: 'copilot',
  grok: 'xai',
};

export function RuntimeMark({ kind }: { kind: Installation['kind'] }) {
  const brand = BRANDS[family(kind)];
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
