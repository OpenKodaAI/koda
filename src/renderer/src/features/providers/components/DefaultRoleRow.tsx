import { useTranslation } from 'react-i18next';
import { InfoTip, ModelSelect, toast } from '@/design-system/primitives';
import { formatCost } from '@/shared/lib/format';
import { blendedPrice } from '../lib/models';
import { useOneShotProviders } from '../runtimes/roles';
import { setDefault } from '../lib/actions';
import { useProvidersData } from '../lib/data';
import { roleIcons } from '../lib/role-icons';
import { allModels, type DefaultRole } from '../store';
import { useModelSelectLabels } from '@/shared/models';

export interface DefaultRoleRowProps {
  role: DefaultRole;
}

/** One kind of work on the left, its model on the right; what it is for and costs is behind the mark. */
export function DefaultRoleRow({ role }: DefaultRoleRowProps) {
  const { t, i18n } = useTranslation('providers');
  const { providers, defaults } = useProvidersData();
  const value = defaults[role];
  const single = role === 'fast' || role === 'title';
  const { choices, local, loading } = useOneShotProviders(providers);
  const options = single ? choices : providers;
  const empty = single && !loading && !options.some((p) => p.models.length > 0);
  const labels = useModelSelectLabels();
  const model = allModels(options).find((item) => item.id === value);
  const price = model ? blendedPrice(model) : null;
  const provider = model ? providers.find((item) => item.id === model.providerId) : undefined;
  // Every conversation's text reaches this provider (L04 §5.8 role consent): said, not buried.
  const consent =
    (role === 'title' || role === 'fast') && provider && provider.auth !== 'local'
      ? t(`role_consent.${role}`, { provider: provider.name })
      : null;
  const cost =
    price === null
      ? t('price_unknown')
      : price > 0
        ? t('defaults.estimate', { price: formatCost(price, i18n.language) })
        : t('defaults.estimateFree');
  const Icon = roleIcons[role];
  const title = t(`defaults.roles.${role}.title`);

  return (
    <div className="group/tip flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-2 py-1.5">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2.5 text-base text-fg">
          <Icon aria-hidden strokeWidth={1.75} className="size-4.5 text-fg-muted" />
          {title}
          <InfoTip>
            {t(`defaults.roles.${role}.hint`)} {cost}
          </InfoTip>
        </span>
        {consent ? <span className="pl-7 text-sm text-fg-muted">{consent}</span> : null}
      </div>
      <ModelSelect
        providers={options}
        disabled={single && (!local || empty)}
        value={value}
        onValueChange={(modelId) => {
          if (!modelId || modelId === value) return;
          void setDefault(role, modelId).then((saved) => {
            if (saved) toast({ tone: 'success', title: t('toast.defaultSet', { role: title }) });
          });
        }}
        labels={empty ? { ...labels, placeholder: t('runtime.noRole.' + role) } : labels}
        align="end"
        aria-label={t('defaults.modelFor', { role: title })}
        variant="plain"
        runtimeInTrigger={false}
      />
    </div>
  );
}
