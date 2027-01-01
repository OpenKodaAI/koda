import { Cpu } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { ProviderIcon } from '@/design-system/brands';
import { ProviderGlyph } from './ProviderGlyph';
import { cn } from '@/shared/lib/cn';

export type ProviderChoice =
  { kind: 'catalog'; provider: Provider } | { kind: 'compatible' } | { kind: 'local' };

export interface ProviderPickerGridProps {
  providers: Provider[];
  onPick: (choice: ProviderChoice) => void;
}

const tile =
  'flex h-24 flex-col items-center justify-center gap-2 rounded-lg border border-line bg-surface px-2 text-sm transition-colors duration-(--duration-fast) hover:border-line-strong hover:bg-raised active:scale-[0.98] disabled:pointer-events-none';

/** Step 1 of "Add provider": every known provider plus custom endpoints. */
export function ProviderPickerGrid({ providers, onPick }: ProviderPickerGridProps) {
  const { t } = useTranslation('providers');
  return (
    <div className="grid grid-cols-3 gap-2">
      {providers.map((provider) => {
        const added = provider.status !== 'disconnected';
        return (
          <button
            key={provider.id}
            type="button"
            disabled={added}
            onClick={() => onPick({ kind: 'catalog', provider })}
            className={cn(tile, 'relative', added && 'cursor-default')}
          >
            <ProviderGlyph provider={provider} size="md" />
            <span className="flex flex-col items-center leading-4">
              <span className="font-medium">{provider.name}</span>
              {/* Already added: say so instead of greying the tile out. */}
              {added ? <span className="text-xs text-fg-muted">{t('add.added')}</span> : null}
            </span>
          </button>
        );
      })}
      <button type="button" onClick={() => onPick({ kind: 'compatible' })} className={tile}>
        <span className="flex size-9 items-center justify-center rounded-lg bg-inset">
          <ProviderIcon brand="custom" size={20} label={null} />
        </span>
        <span className="text-center leading-4 font-medium">{t('add.compatible')}</span>
      </button>
      <button type="button" onClick={() => onPick({ kind: 'local' })} className={tile}>
        <span className="flex size-9 items-center justify-center rounded-lg bg-inset">
          <Cpu strokeWidth={1.75} className="size-5" />
        </span>
        <span className="text-center leading-4 font-medium">{t('add.local')}</span>
      </button>
    </div>
  );
}
