import { useTranslation } from 'react-i18next';
import { ModelIcon } from '@/design-system/brands';
import { useProvidersData } from '../lib/data';
import { defaultRoles, roleIcons } from '../lib/role-icons';
import { allModels, useProviders } from '../store';

/** What does what now: the model of each kind of work. A tile opens "Defaults". */
export function DefaultsStrip() {
  const { t } = useTranslation('providers');
  const { providers, defaults } = useProvidersData();
  const setTab = useProviders((state) => state.setTab);
  const models = allModels(providers);

  return (
    <ul className="grid grid-cols-2 gap-2 @3xl:grid-cols-4">
      {defaultRoles.map((role) => {
        const Icon = roleIcons[role];
        const model = models.find((item) => item.id === defaults[role]);
        return (
          <li key={role} className="min-w-0">
            <button
              type="button"
              onClick={() => setTab('defaults')}
              className="flex w-full flex-col gap-2 rounded-lg border border-line bg-surface px-3.5 py-3 text-left transition-colors duration-(--duration-fast) hover:border-line-strong hover:bg-raised"
            >
              <span className="flex items-center gap-1.5 text-xs text-fg-muted">
                <Icon aria-hidden strokeWidth={1.75} className="size-3.5" />
                {t(`defaults.roles.${role}.title`)}
              </span>
              <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                {model ? <ModelIcon model={model.slug} size={16} label={null} color /> : null}
                <span className="truncate">{model?.name ?? t('defaults.none')}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
