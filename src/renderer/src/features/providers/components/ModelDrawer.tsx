import { useTranslation } from 'react-i18next';
import { ModelIcon } from '@/design-system/brands';
import { Drawer, KeyValue, Switch } from '@/design-system/primitives';
import { formatContext, formatPrice } from '../lib/models';
import { setModelEnabled } from '../lib/actions';
import { useProviderList } from '../lib/data';
import { allModels, useProviders } from '../store';
import { CapabilityList } from './CapabilityList';
import { ModelFactsSection } from './ModelFactsSection';
import { ModelUsedBy } from './ModelUsedBy';
import { SetDefaultMenu } from './SetDefaultMenu';

/** Side drawer with everything about one model. */
export function ModelDrawer() {
  const { t, i18n } = useTranslation('providers');
  const perMTok = (value: number | null) => {
    if (value === null) return t('price_unknown');
    const price = formatPrice(value, i18n.language);
    return price ? t('drawer.perMTok', { price }) : t('free');
  };
  const providers = useProviderList();
  const drawerModelId = useProviders((state) => state.drawerModelId);
  const openModel = useProviders((state) => state.openModel);
  const model = allModels(providers).find((item) => item.id === drawerModelId);
  const provider = providers.find((item) => item.id === model?.providerId);
  const usable = provider?.status === 'connected';

  return (
    <Drawer
      open={model !== undefined}
      onOpenChange={(open) => !open && openModel(null)}
      title={model?.name}
      description={model ? <span className="font-mono">{model.slug}</span> : undefined}
      width={440}
      closeLabel={t('common:actions.close')}
      bodyClassName="flex flex-col gap-6 p-4"
      footer={
        model ? (
          <SetDefaultMenu modelId={model.id} disabled={!model.enabled || !usable} />
        ) : undefined
      }
    >
      {model && provider ? (
        <>
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-inset text-fg">
              <ModelIcon
                model={model.slug}
                provider={provider.brand}
                size={24}
                label={null}
                color
              />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-sm text-fg-muted">
                {provider.name} · {t(`tier.${model.tier}`)}
              </span>
              {model.description ? (
                <p className="text-sm text-fg-secondary">{model.description}</p>
              ) : null}
            </div>
          </div>
          <div className="flex min-h-13 items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
            <span className="flex flex-col">
              <label htmlFor="model-drawer-enabled" className="text-sm font-medium">
                {t('drawer.enabled')}
              </label>
              <span className="text-xs text-fg-muted">
                {usable
                  ? t('drawer.enabledHint')
                  : t('drawer.providerOff', { name: provider.name })}
              </span>
            </span>
            <Switch
              id="model-drawer-enabled"
              checked={model.enabled}
              disabled={!usable}
              onCheckedChange={(enabled) => void setModelEnabled(model.id, enabled)}
            />
          </div>
          <KeyValue
            divided
            items={[
              {
                label: t('drawer.context'),
                value: t('drawer.tokens', {
                  value: formatContext(model.contextWindow, i18n.language),
                }),
              },
              { label: t('drawer.input'), value: perMTok(model.inputPricePerMTok) },
              { label: t('drawer.output'), value: perMTok(model.outputPricePerMTok) },
              { label: t('drawer.slug'), value: model.slug, mono: true },
            ]}
          />
          <CapabilityList value={model.capabilities} />
          <ModelFactsSection key={model.id} modelId={model.id} local={model.tier === 'local'} />
          <ModelUsedBy modelId={model.id} />
        </>
      ) : null}
    </Drawer>
  );
}
