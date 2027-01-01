import { useTranslation } from 'react-i18next';
import type { Model, Provider } from '@/domain';
import { useModelSelectLabels } from '@/shared/models';
import { ModelIcon } from '@/design-system/brands';
import { Badge, Switch } from '@/design-system/primitives';
import { formatContext } from '../lib/models';
import { setModelEnabled } from '../lib/actions';
import { useDefaults } from '../lib/data';
import { useProviders, type DefaultRole } from '../store';
import { CapabilityGlyphs } from './CapabilityGlyphs';
import { Price } from './Price';

export interface ModelRowProps {
  model: Model;
  provider: Pick<Provider, 'brand' | 'status' | 'name'>;
}

const roles: DefaultRole[] = ['chat', 'coding', 'fast', 'title'];

/** Model logo, name, "context · price" meta, capability hints and a switch to turn it on. */
export function ModelRow({ model, provider }: ModelRowProps) {
  const { t, i18n } = useTranslation('providers');
  const runtime = useModelSelectLabels().runtime(model);
  const openModel = useProviders((state) => state.openModel);
  const defaults = useDefaults();
  const usable = provider.status === 'connected';
  const defaultFor = roles.filter((role) => defaults[role] === model.id);

  return (
    <li className="group relative -mx-2 flex min-h-14 items-center gap-3 rounded-lg px-2 py-2 transition-colors duration-(--duration-fast) hover:bg-hover">
      <span className="flex size-8 shrink-0 items-center justify-center text-fg">
        <ModelIcon model={model.slug} provider={provider.brand} size={20} label={null} color />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2">
          <button
            type="button"
            onClick={() => openModel(model.id)}
            className="truncate text-left text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-ring"
          >
            {model.name}
          </button>
          {model.deprecated ? (
            <Badge size="sm" tone="warning" className="shrink-0">
              {t('models.deprecated')}
            </Badge>
          ) : null}
          {defaultFor.length ? (
            <span className="truncate text-xs text-fg-muted">
              {t('models.defaultFor', {
                roles: defaultFor.map((role) => t(`defaults.roles.${role}.title`)).join(', '),
              })}
            </span>
          ) : null}
        </span>
        <span className="truncate text-xs text-fg-muted tabular">
          {runtime && <>{runtime} · </>}
          {t('models.meta', { context: formatContext(model.contextWindow, i18n.language) })}
          {' · '}
          <Price model={model} className="text-fg-muted" />
        </span>
      </div>
      <CapabilityGlyphs
        value={model.capabilities}
        className="relative z-10 hidden @md:inline-flex"
      />
      <Switch
        size="sm"
        className="relative z-10 ml-2"
        checked={model.enabled}
        disabled={!usable}
        onCheckedChange={(enabled) => void setModelEnabled(model.id, enabled)}
        aria-label={t('models.toggle', { name: model.name })}
      />
    </li>
  );
}
