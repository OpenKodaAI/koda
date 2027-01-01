import { Shuffle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MascotSpec } from '@/domain';
import { MascotPicker } from '@/design-system/mascots';
import { IconButton } from '@/design-system/primitives';
import { surpriseMascot } from '../lib/mascot';

export interface LookChoiceProps {
  value: MascotSpec;
  onChange: (next: MascotSpec) => void;
}

/**
 * How the character looks: colour, shape and one accessory, or another one drawn for you. The
 * header of the page shows it large. Moods are never picked by hand: they follow the work.
 */
export function LookChoice({ value, onChange }: LookChoiceProps) {
  const { t } = useTranslation('agents');
  return (
    <section className="flex flex-col gap-3" aria-label={t('identity.look')}>
      <header className="flex min-h-control-md items-center gap-2">
        <h4 className="flex-1 text-sm text-fg-muted">{t('identity.look')}</h4>
        <IconButton
          label={t('identity.surprise')}
          title={t('identity.surprise')}
          onClick={() => onChange(surpriseMascot(value))}
          className="[&_svg]:transition-transform [&_svg]:duration-(--duration-slow) hover:[&_svg]:rotate-180"
        >
          <Shuffle strokeWidth={1.75} />
        </IconButton>
      </header>
      <MascotPicker preview={false} value={value} onChange={onChange} />
    </section>
  );
}
