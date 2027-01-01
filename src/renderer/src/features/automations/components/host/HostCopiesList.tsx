import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { Checkbox, Link } from '@/design-system/primitives';
import { AllowOnHosts, integrationHref } from '@/features/integrations';
import { legacyModelId, runCommand, useModelViews, type HostCopies } from '@/services';
import { formatBytes } from '@/shared/lib/format';

/** The notes, files, accounts and models that a host gets, and the ones that it does not get. */
export function HostCopiesList({ copies, host }: { copies: HostCopies; host: string }) {
  const { t, i18n } = useTranslation('automations');
  const models = useModelViews();
  const { memory, knowledge, accounts, servers } = copies;
  const size = (bytes: number) => formatBytes(bytes, i18n.language);
  return (
    <div className="flex flex-col gap-4 text-sm">
      <Part title={t('host_copies.memory')}>
        <p>
          {memory.entries === 0
            ? t('host_copies.noMemory')
            : t('host_copies.notes', { count: memory.entries, size: size(memory.bytes) })}
        </p>
      </Part>
      {knowledge.length > 0 ? (
        <Part title={t('host_copies.knowledge')} hint={t('host_copies.knowledgeHint')}>
          <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
            {knowledge.map(({ itemId, name, bytes, onHosts }) => (
              <li key={itemId}>
                <Checkbox
                  label={name}
                  description={size(bytes)}
                  checked={onHosts}
                  onCheckedChange={(next) =>
                    void runCommand('knowledge.setHostCopy', {
                      id: itemId,
                      enabled: next === true,
                    }).catch(() => undefined)
                  }
                />
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {accounts.length > 0 ? (
        <Part title={t('host_copies.accounts')}>
          <ul className="flex flex-col gap-2">
            {accounts.map(({ integrationId, accountId, label, way }) => (
              <li key={accountId} className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-fg">{label}</span>
                  <span className="text-xs text-fg-muted">
                    {t(`host_copies.way.${way}`, { host })}
                  </span>
                </span>
                {way === 'allow' ? (
                  <AllowOnHosts id={integrationId} accountId={accountId} label={label} />
                ) : way === 'sign-in' ? (
                  <Link asChild>
                    <RouterLink to={integrationHref(integrationId, accountId)}>
                      {t('host_copies.openAccount')}
                    </RouterLink>
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {servers.length > 0 ? (
        <Part title={t('host_copies.servers')} hint={t('host_copies.serversHint')}>
          <p>{servers.join(', ')}</p>
        </Part>
      ) : null}
      {copies.models.length > 0 ? (
        <Part title={t('host_copies.models')} hint={t('host_copies.modelsHint', { host })}>
          <p>
            {copies.models
              .map(
                (id) =>
                  models.data?.find((one) => one.id === legacyModelId(id))?.name ??
                  t('host_copies.unknownModel'),
              )
              .join(', ')}
          </p>
        </Part>
      ) : null}
    </div>
  );
}

function Part({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-fg-secondary">{title}</h3>
      {hint ? <p className="text-xs text-fg-muted">{hint}</p> : null}
      {children}
    </section>
  );
}
