import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Reveal } from '@/design-system/motion';
import { PageBody } from '@/design-system/primitives';
import { useProviderList } from '../lib/data';
import { useLocalServers } from '../lib/use-local-servers';
import { AvailableProvider } from './AvailableProvider';
import { FoundHere } from './FoundHere';
import { ProviderRow } from './ProviderRow';
import { QuickConnect } from './QuickConnect';

/** What is connected, then every way to add one: a field for a key, what is here, and the logos. */
export function ProviderCatalog() {
  const { t } = useTranslation('providers');
  const providers = useProviderList();
  const active = providers.filter((provider) => provider.status !== 'disconnected');
  const { servers } = useLocalServers();
  // One that was found here has its own line, which needs one press.
  const found = (servers ?? []).map((server) => server.brand);
  const available = providers.filter(
    ({ status, brand }) =>
      status === 'disconnected' && !(brand === 'ollama' && found.includes('ollama')),
  );

  return (
    <PageBody maxWidth="md" className="@container flex flex-col gap-12 px-8 pt-8 pb-16">
      {active.length > 0 ? (
        <Group id="active" title={t('list.active')} index={0}>
          <ul className="-mx-3 flex flex-col">
            {active.map((provider) => (
              <li key={provider.id}>
                <ProviderRow provider={provider} />
              </li>
            ))}
          </ul>
        </Group>
      ) : null}
      <Group id="available" title={t('list.available')} index={1}>
        <div className="flex flex-col gap-6">
          <QuickConnect />
          <FoundHere servers={servers} />
          {available.length > 0 ? (
            <ul className="-mx-3 grid grid-cols-2 @lg:grid-cols-3">
              {available.map((provider) => (
                <li key={provider.id} className="min-w-0">
                  <AvailableProvider provider={provider} />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </Group>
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
      <section aria-labelledby={`providers-${id}`} className="flex flex-col gap-2">
        <h2 id={`providers-${id}`} className="text-sm text-fg-muted">
          {title}
        </h2>
        {children}
      </section>
    </Reveal>
  );
}
