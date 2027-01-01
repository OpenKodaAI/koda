import { Check, Server } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { brandLabel, ProviderIcon } from '@/design-system/brands';
import { cn } from '@/shared/lib/cn';
import type { ProviderChoice } from '../lib/onboarding-reducer';

export interface ProviderCardProps {
  provider: ProviderChoice;
  selected: boolean;
  /** Another one is picked: this one steps back. */
  quiet: boolean;
  disabled?: boolean;
  connected: boolean;
  onSelect: () => void;
}

/** A provider: its mark in a tile and its name under it, with a tick once connected. */
export function ProviderCard({
  provider,
  selected,
  quiet,
  connected,
  disabled,
  onSelect,
}: ProviderCardProps) {
  const { t } = useTranslation('onboarding');
  const name = provider === 'other' ? t('connect.other') : brandLabel(provider);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={selected}
      onClick={onSelect}
      className="group flex w-20 flex-col items-center gap-2 text-sm outline-none"
    >
      <span
        className={cn(
          'relative flex size-16 items-center justify-center rounded-2xl border text-fg transition-[border-color,background-color,opacity,scale] duration-120 group-focus-visible:ring-2 group-focus-visible:ring-line-strong group-active:scale-95',
          selected
            ? 'border-fg bg-raised'
            : 'border-line bg-surface group-hover:border-line-strong group-hover:bg-raised',
          quiet && 'opacity-60 group-hover:opacity-100',
        )}
      >
        {provider === 'other' ? (
          <Server strokeWidth={1.75} className="size-6" />
        ) : (
          <ProviderIcon brand={provider} size={26} label={null} color />
        )}
        {connected ? (
          <span className="absolute -top-1 -right-1 flex size-5 animate-scale-in items-center justify-center rounded-full bg-success text-canvas">
            <Check strokeWidth={2.5} className="size-3" />
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          'font-medium transition-colors duration-120',
          selected ? 'text-fg' : 'text-fg-muted group-hover:text-fg',
        )}
      >
        {name}
      </span>
    </button>
  );
}
