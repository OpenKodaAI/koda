import { useTranslation } from 'react-i18next';
import { capabilities, type Capability } from '../lib/models';
import { capabilityIcons } from './CapabilityGlyphs';

export interface CapabilityListProps {
  value: Capability[];
}

/** What the model can do, as quiet icon + label pairs. */
export function CapabilityList({ value }: CapabilityListProps) {
  const { t } = useTranslation('providers');
  const list = capabilities.filter((capability) => value.includes(capability));
  if (list.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{t('drawer.capabilities')}</h3>
      <ul className="flex flex-wrap gap-x-5 gap-y-2">
        {list.map((capability) => {
          const Icon = capabilityIcons[capability];
          return (
            <li key={capability} className="flex items-center gap-1.5 text-sm text-fg-secondary">
              <Icon strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
              {t(`capability.${capability}`)}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
