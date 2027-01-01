import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PageBody } from '@/design-system/primitives';
import { Reveal } from '@/design-system/motion';
import { useProviderList } from '../lib/data';
import { AvailableProvider } from './AvailableProvider';
import { DefaultsStrip } from './DefaultsStrip';
import { ProviderRow } from './ProviderRow';

/** Providers in the catalog language: connected, the model of each kind of work, then the ones to add. */
export function ProviderCatalog() {
  const { t } = useTranslation('providers');
  const providers = useProviderList();
  const active = providers.filter((provider) => provider.status !== 'disconnected');
  const available = providers.filter((provider) => provider.status === 'disconnected');

  return (
    <PageBody maxWidth="lg" className="@container flex flex-col gap-10 px-8 pt-8 pb-12">
      {active.length > 0 ? (
        <Group id="active" title={t('list.active')} index={0}>
          <ul className="grid grid-cols-1 gap-x-10 gap-y-1 @2xl:grid-cols-2">
            {active.map((provider) => (
              <li key={provider.id} className="min-w-0">
                <ProviderRow provider={provider} />
              </li>
            ))}
          </ul>
        </Group>
      ) : null}
      {active.length > 0 ? (
        <Group id="defaults" title={t('defaults.title')} index={1}>
          <DefaultsStrip />
        </Group>
      ) : null}
      {available.length > 0 ? (
        <Group id="available" title={t('list.available')} index={2}>
          <ul className="grid grid-cols-1 gap-x-8 gap-y-1 @lg:grid-cols-2 @4xl:grid-cols-3">
            {available.map((provider) => (
              <li key={provider.id} className="min-w-0">
                <AvailableProvider provider={provider} />
              </li>
            ))}
          </ul>
        </Group>
      ) : null}
    </PageBody>
  );
}

interface GroupProps {
  id: string;
  title: string;
  index: number;
  children: ReactNode;
}

function Group({ id, title, index, children }: GroupProps) {
  return (
    <Reveal index={index}>
      <section aria-labelledby={`providers-${id}`} className="flex flex-col gap-3">
        <h2 id={`providers-${id}`} className="text-lg font-medium">
          {title}
        </h2>
        {children}
      </section>
    </Reveal>
  );
}
